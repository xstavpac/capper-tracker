// +EV checks: at import (evImportFields) and at T-20 / T-2 (the ev-check cron, runEvCheckMinute).
//
// Import: priced from the odds the import already loaded for the pick (the pricing loader: today's snapshot or the
// shared fresh listing, US books only) - no extra Odds API call and no extra DB read. Those listings carry no
// Pinnacle, so import EV is consensus (>= 3 US books at the exact line) or unavailable.
//
// Cron, once a minute:
//   1. readDueSlots: ONE aggregate query over the picks_ev_due_idx partial index -> (sport, start time) pairs with a
//      check due. No pick rows, no game details. Empty -> the route returns at once, no logging, nothing else read.
//   2. claimDuePicks: one UPDATE ... RETURNING per check kind stamps evT20DoneAt / evT2DoneAt BEFORE any request, so
//      an overlapping or repeated run finds nothing to claim and is a no-op.
//   3. ONE Odds API request per sport covering every due game (Pinnacle + 9 US books, only the markets needed).
//   4. One UPDATE per claimed pick, guarded by gameTime > now: nothing is written after the start, and nothing after
//      T-2 (the claim set evT2DoneAt, and no claim matches a row that has it).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { easternDateKey, easternDayStart } from "@/lib/dates";
import { checkEv, EV_T20_WINDOW_MIN, EV_T2_WINDOW_MIN, evSpecForPick, evUnavailableReasonFor, type EvEvent, type EvUnavailableReason } from "@/lib/ev";
import type { EvImportFields } from "@/lib/ev-stamp";
import {
  EV_ALT_MAX_CALLS_PER_RUN,
  EV_DAILY_CALL_CAP,
  evAltOddsUrl,
  evOddsUrl,
  marketsForPicks,
  matchEvEvent,
  planAltRequests,
  planAltUpdate,
  planEvUpdate,
  type AltCandidate,
  type AltRequest,
  type ClaimedPick,
  type EvCheckKind,
  type EvUpdate,
} from "@/lib/ev-recheck";
import { LIVE_SPORTS, ODDS_API_BASE_URL, readOddsApiCredits, resolveOddsGame, type OddsGame, type OddsLoader } from "@/server/data/odds";
import { getLatestCreditUsageLevel, persistOddsApiUsage } from "@/server/data/odds-api-usage";
import { evBadgeVisiblyChanged, evUpdateChangesStoredValue, type EvPriorColumns } from "@/lib/ev-badge-change";
import { revalidatePicksTagOnly } from "@/server/data/pick-cache-invalidation";

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

// The import's EV for one resolved pick, from the odds it already loaded. Empty (no fields) whenever there is nothing
// to compute - the insert (lib/ev-stamp.ts) then decides 'unavailable' or no EV at all. Never throws: EV must never
// fail an import.
export async function evImportFields(args: {
  sportKey: string;
  game: { homeTeam: string; awayTeam: string; commenceTime: string };
  betType: string;
  period: string | undefined;
  pickedSide: string | null;
  totalSide: "over" | "under" | undefined;
  line: number | null;
  odds: number;
  loader: OddsLoader;
}): Promise<EvImportFields> {
  try {
    if (args.period !== "FULL_GAME") return {};
    const spec = evSpecForPick({
      betType: args.betType,
      period: args.period,
      pickedSide: args.pickedSide,
      totalSide: args.totalSide === "over" ? "OVER" : args.totalSide === "under" ? "UNDER" : null,
      line: args.line,
    });
    if (!spec) return {};
    const event = await resolveOddsGame(args.sportKey, args.game, args.loader);
    if (!event) return { evUnavailableReason: "event_unmatched" };
    const r = checkEv(event, spec, args.odds);
    if (!r.ok) return { evUnavailableReason: evUnavailableReasonFor(r.reason), ...(r.sharpLine !== null ? { evSharpLine: r.sharpLine } : {}) };
    return {
      evImportPct: r.pct,
      evFairProb: r.fairProb,
      evSource: r.source,
      evSharpLine: r.sharpLine,
      evSharpOdds: r.sharpOdds === null ? null : Math.round(r.sharpOdds),
    };
  } catch (err) {
    console.error("[ev-import] EV skipped", JSON.stringify({ sportKey: args.sportKey, error: err instanceof Error ? err.message : String(err) }));
    return {};
  }
}

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------

const minutes = (now: Date, m: number) => new Date(now.getTime() + m * 60_000);

export type DueSlot = { sportName: string; gameTime: Date };

// The per-minute query. Returns (sport, start time) pairs only - never a pick row. Served by picks_ev_due_idx
// (gameTime WHERE evStatus IS NOT NULL AND evT2DoneAt IS NULL), which holds only picks still waiting on a check.
export async function readDueSlots(now: Date): Promise<DueSlot[]> {
  const t20From = minutes(now, EV_T20_WINDOW_MIN.from);
  const t20To = minutes(now, EV_T20_WINDOW_MIN.to);
  const t2From = minutes(now, EV_T2_WINDOW_MIN.from);
  const t2To = minutes(now, EV_T2_WINDOW_MIN.to);
  return prisma.$queryRaw<DueSlot[]>`
    SELECT s."name" AS "sportName", p."gameTime"
    FROM "picks" p JOIN "sports" s ON s."id" = p."sportId"
    WHERE p."evStatus" IS NOT NULL AND p."evT2DoneAt" IS NULL AND p."status" = 'PENDING'
      AND p."gameTime" >= ${t2From} AND p."gameTime" <= ${t20To}
      AND (
        (p."evT20DoneAt" IS NULL AND p."gameTime" >= ${t20From})
        OR p."gameTime" <= ${t2To}
      )
    GROUP BY s."name", p."gameTime"
  `;
}

// A claimed pick plus its owner and its EV columns as they were before this run (the claim stamps only evT20DoneAt /
// evT2DoneAt): what lets the write-back skip a write that changes nothing and bust the owner's picks:<userId> cache
// tag only when the visible badge changes (lib/ev-badge-change.ts). ~60 bytes a claimed pick on the claim's own
// RETURNING - no extra statement.
export type ClaimedPickWithPrior = ClaimedPick & { userId: string; prior: EvPriorColumns };
type ClaimRow = Omit<ClaimedPick, "kind"> & { userId: string } & Omit<EvPriorColumns, "evStatus">;

const CLAIM_RETURNING = Prisma.sql`
  RETURNING p."id", s."name" AS "sportName", p."homeTeam", p."awayTeam", p."gameTime", p."betType"::text AS "betType",
    p."period"::text AS "period", p."pickedSide"::text AS "pickedSide", p."betDetail", p."line", p."odds", p."evStatus",
    p."userId", p."evImportPct", p."evCurrentPct", p."evFairProb", p."evSource", p."evCheckedAt", p."evSharpLine",
    p."evSharpOdds", p."evClosePct", p."evUnavailableReason"`;

// Stamps the check as done BEFORE any request, and returns exactly the picks this run stamped.
export async function claimDuePicks(now: Date): Promise<ClaimedPickWithPrior[]> {
  const t20Rows = await prisma.$queryRaw<ClaimRow[]>`
    UPDATE "picks" p SET "evT20DoneAt" = ${now}
    FROM "sports" s
    WHERE s."id" = p."sportId" AND p."evStatus" IS NOT NULL AND p."evT2DoneAt" IS NULL AND p."evT20DoneAt" IS NULL
      AND p."status" = 'PENDING'
      AND p."gameTime" >= ${minutes(now, EV_T20_WINDOW_MIN.from)} AND p."gameTime" <= ${minutes(now, EV_T20_WINDOW_MIN.to)}
    ${CLAIM_RETURNING}
  `;
  const t2Rows = await prisma.$queryRaw<ClaimRow[]>`
    UPDATE "picks" p SET "evT2DoneAt" = ${now}, "evT20DoneAt" = COALESCE(p."evT20DoneAt", ${now})
    FROM "sports" s
    WHERE s."id" = p."sportId" AND p."evStatus" IS NOT NULL AND p."evT2DoneAt" IS NULL
      AND p."status" = 'PENDING'
      AND p."gameTime" >= ${minutes(now, EV_T2_WINDOW_MIN.from)} AND p."gameTime" <= ${minutes(now, EV_T2_WINDOW_MIN.to)}
    ${CLAIM_RETURNING}
  `;
  const tag =
    (kind: EvCheckKind) =>
    (r: ClaimRow): ClaimedPickWithPrior => ({
      ...r,
      kind,
      prior: {
        evStatus: r.evStatus,
        evImportPct: r.evImportPct,
        evCurrentPct: r.evCurrentPct,
        evFairProb: r.evFairProb,
        evSource: r.evSource,
        evCheckedAt: r.evCheckedAt,
        evSharpLine: r.evSharpLine,
        evSharpOdds: r.evSharpOdds,
        evClosePct: r.evClosePct,
        evUnavailableReason: r.evUnavailableReason,
      },
    });
  return [...t20Rows.map(tag("t20")), ...t2Rows.map(tag("t2"))];
}

// A request that bought nothing: give the claims back, so the next minute (still inside the window) retries.
async function releaseClaims(picks: ClaimedPick[], now: Date): Promise<void> {
  const t20 = picks.filter((p) => p.kind === "t20").map((p) => p.id);
  const t2 = picks.filter((p) => p.kind === "t2").map((p) => p.id);
  if (t20.length) await prisma.pick.updateMany({ where: { id: { in: t20 }, evT20DoneAt: now, evT2DoneAt: null }, data: { evT20DoneAt: null } });
  if (t2.length) await prisma.pick.updateMany({ where: { id: { in: t2 }, evT2DoneAt: now }, data: { evT2DoneAt: null } });
}

export type SportFetch =
  | { ok: true; games: OddsGame[] }
  | { ok: false; reason: "no_api_key" | "credit_gate" | "daily_cap" | "fetch_failed" | "no_markets"; retry: boolean };

// The one request for one sport. Gated like the other lower-priority buyers: nothing at >= 95% of the monthly
// credits, and at most EV_DAILY_CALL_CAP calls an Eastern day.
async function fetchSportOdds(sportKey: string, picks: ClaimedPick[], now: Date): Promise<SportFetch> {
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) return { ok: false, reason: "no_api_key", retry: false };
  const markets = marketsForPicks(picks);
  if (markets.length === 0) return { ok: false, reason: "no_markets", retry: false };
  const [level, callsToday] = await Promise.all([
    getLatestCreditUsageLevel(),
    prisma.oddsApiUsageLog.count({ where: { caller: "ev-check", pollTimestamp: { gte: easternDayStart(easternDateKey(now)) } } }),
  ]);
  if (level === "stop_lower_priority") return { ok: false, reason: "credit_gate", retry: false };
  if (callsToday >= EV_DAILY_CALL_CAP) return { ok: false, reason: "daily_cap", retry: false };

  const url = evOddsUrl({ baseUrl: ODDS_API_BASE_URL, sportKey, apiKey, markets, gameTimes: picks.map((p) => p.gameTime) });
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch (err) {
    console.error("[ev-check] odds fetch threw", JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) }));
    return { ok: false, reason: "fetch_failed", retry: true };
  }
  const credits = readOddsApiCredits(res, { sportKey, requestSportKey: sportKey });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error("[ev-check] odds fetch failed", JSON.stringify({ sportKey, status: res.status, body: body.slice(0, 300) }));
    await persistOddsApiUsage({ sportKey, marketsRequested: markets, eventsRequested: 0, credits, httpStatus: res.status, caller: "ev-check" }).catch(() => undefined);
    return { ok: false, reason: "fetch_failed", retry: res.status >= 500 };
  }
  const raw = (await res.json()) as unknown;
  const list = Array.isArray(raw) ? raw : [];
  const games: OddsGame[] = list.map((g: { id: string; sport_key: string; home_team: string; away_team: string; commence_time: string; bookmakers?: OddsGame["bookmakers"] }) => ({
    id: g.id,
    sportKey: g.sport_key,
    homeTeam: g.home_team,
    awayTeam: g.away_team,
    commenceTime: g.commence_time,
    bookmakers: g.bookmakers ?? [],
  }));
  await persistOddsApiUsage({ sportKey, marketsRequested: markets, eventsRequested: games.length, credits, httpStatus: res.status, caller: "ev-check" }).catch((err) =>
    console.error("[ev-check] usage log failed", JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) }))
  );
  return { ok: true, games };
}

// The only columns a recheck ever writes: EV columns, never a uniqueKey / category input.
const EV_UPDATE_COLUMNS = new Set<keyof EvUpdate>([
  "evStatus",
  "evCurrentPct",
  "evFairProb",
  "evSource",
  "evSharpOdds",
  "evSharpLine",
  "evCheckedAt",
  "evClosePct",
  "evUnavailableReason",
]);

// One pick's write-back. "gameTime" > now() in the WHERE: nothing is ever written after the start (forward-only:
// a pick whose game has started is never recomputed).
async function writeEvUpdate(id: string, update: Partial<EvUpdate>): Promise<number> {
  const sets = Object.entries(update)
    .filter(([k, v]) => EV_UPDATE_COLUMNS.has(k as keyof EvUpdate) && v !== undefined)
    .map(([k, v]) => Prisma.sql`${Prisma.raw(`"${k}"`)} = ${v}`);
  if (sets.length === 0) return 0;
  return prisma.$executeRaw`UPDATE "picks" SET ${Prisma.join(sets, ", ")} WHERE "id" = ${id} AND "gameTime" > now()`;
}

// The write-back for one claimed pick: skipped when it would change no stored value, and the owner noted in
// `badgeChanged` only when the badge the user SEES changed (evBadgeVisiblyChanged; the checked-at time alone does not
// count). The run busts each noted user's picks:<userId> tag once at the end.
async function writeBack(p: ClaimedPickWithPrior, update: Partial<EvUpdate>, badgeChanged: Set<string>): Promise<number> {
  if (!evUpdateChangesStoredValue(p.prior, update)) return 0;
  const n = await writeEvUpdate(p.id, update);
  if (n > 0 && evBadgeVisiblyChanged(p.prior, update, p)) badgeChanged.add(p.userId);
  return n;
}

// One sport's outcome in a run: what the cron logs, one line per sport.
export type EvSportSummary = {
  sportKey: string;
  // picks claimed (due) for this sport in this run
  picks: number;
  result: string;
  // events the Odds API returned (absent when no request was made / it failed)
  games?: number;
  priced?: number;
  unpriced?: Partial<Record<EvUnavailableReason, number>>;
  // Pinnacle alternate-line pass: requests made, picks it priced, events skipped by the per-run budget.
  alt?: { calls: number; priced: number; budgetSkipped: number };
};

export type EvRunSummary = {
  claimed: number;
  written: number;
  sports: EvSportSummary[];
  // Users whose visible +EV badge changed this run: each got ONE picks:<userId> bust at the end of the run.
  badgeChangedUsers: number;
};

type AltFetch = { ok: true; event: EvEvent } | { ok: false };

// One per-event request for Pinnacle's alternate lines (the caller checked the credit gate). Never made for an event
// that has started: the endpoint would return in-play prices.
async function fetchAltLines(sportKey: string, req: AltRequest<OddsGame>, apiKey: string): Promise<AltFetch> {
  const url = evAltOddsUrl({ baseUrl: ODDS_API_BASE_URL, sportKey, eventId: req.eventId, apiKey, markets: req.markets });
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch (err) {
    console.error("[ev-check] alt fetch threw", JSON.stringify({ sportKey, eventId: req.eventId, error: err instanceof Error ? err.message : String(err) }));
    return { ok: false };
  }
  const credits = readOddsApiCredits(res, { sportKey, requestSportKey: sportKey });
  const logUsage = () =>
    persistOddsApiUsage({ sportKey, marketsRequested: req.markets, eventsRequested: 1, credits, httpStatus: res.status, caller: "ev-check-alt" }).catch((err) =>
      console.error("[ev-check] alt usage log failed", JSON.stringify({ sportKey, error: err instanceof Error ? err.message : String(err) }))
    );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error("[ev-check] alt fetch failed", JSON.stringify({ sportKey, eventId: req.eventId, status: res.status, body: body.slice(0, 300) }));
    await logUsage();
    return { ok: false };
  }
  const raw = (await res.json()) as { commence_time?: string; bookmakers?: OddsGame["bookmakers"] };
  await logUsage();
  // Live-odds guard on the response too.
  if (raw.commence_time && Date.parse(raw.commence_time) <= Date.now()) return { ok: false };
  // The pick's orientation (req.event may be mirrored); outcomes are keyed by team name, so prices follow the team.
  return { ok: true, event: { homeTeam: req.event.homeTeam, awayTeam: req.event.awayTeam, bookmakers: raw.bookmakers ?? [] } };
}

// Everything after a non-empty readDueSlots. Each sport is independent: one failing never stops another.
// `altBudget`: the most alternate-line requests this run may make, all sports together.
export async function runEvChecks(now: Date, altBudget: number = EV_ALT_MAX_CALLS_PER_RUN): Promise<EvRunSummary> {
  const claimed = await claimDuePicks(now);
  const bySport = new Map<string, ClaimedPickWithPrior[]>();
  const badgeChanged = new Set<string>();
  for (const p of claimed) {
    const sportKey = LIVE_SPORTS.find((s) => s.label.toUpperCase() === p.sportName.toUpperCase())?.key;
    if (!sportKey) continue; // the insert never gives EV to a sport with no odds feed; nothing to do
    bySport.set(sportKey, [...(bySport.get(sportKey) ?? []), p]);
  }

  const summary: EvRunSummary = { claimed: claimed.length, written: 0, sports: [], badgeChangedUsers: 0 };
  let altLeft = altBudget;
  let altGate: Promise<boolean> | null = null; // credit gate: read once per run, only when an alt call is wanted
  for (const [sportKey, picks] of bySport) {
    try {
      const fetched = await fetchSportOdds(sportKey, picks, now);
      if (!fetched.ok) {
        if (fetched.retry) await releaseClaims(picks, now);
        else for (const p of picks) summary.written += await writeBack(p, { evUnavailableReason: "request_failed" }, badgeChanged);
        summary.sports.push({
          sportKey,
          picks: picks.length,
          result: fetched.reason + (fetched.retry ? " (released)" : ""),
          ...(fetched.retry ? {} : { priced: 0, unpriced: { request_failed: picks.length } }),
        });
        continue;
      }
      const writeAt = new Date();
      const updates = new Map<string, EvUpdate>();
      const altCandidates: AltCandidate<OddsGame>[] = [];
      for (const p of picks) {
        const match = matchEvEvent(fetched.games, p, sportKey, writeAt);
        const update = match.ok ? planEvUpdate(p, match.event, writeAt) : planEvUpdate(p, null, writeAt, match.reason);
        updates.set(p.id, update);
        if (match.ok && update.evUnavailableReason === "line_mismatch") altCandidates.push({ pick: p, event: match.event });
      }

      // Pinnacle alternate lines for the spread / total picks still off the number: one request per event (all its
      // mismatched picks, only the markets they need), at most altBudget requests a run.
      let alt: EvSportSummary["alt"];
      const apiKey = process.env.ODDS_API_KEY;
      if (altCandidates.length > 0 && apiKey) {
        altGate ??= getLatestCreditUsageLevel().then((level) => level !== "stop_lower_priority");
        if (await altGate) {
          const { requests, skipped } = planAltRequests(altCandidates, altLeft);
          alt = { calls: 0, priced: 0, budgetSkipped: skipped.length };
          if (skipped.length > 0) {
            console.log(
              "[ev-check] alt budget exceeded",
              JSON.stringify({ sport: sportKey, maxPerRun: altBudget, skippedEvents: skipped.length, skippedPicks: skipped.reduce((n, r) => n + r.picks.length, 0) })
            );
          }
          for (const req of requests) {
            if (Date.parse(req.event.commenceTime) <= Date.now()) continue;
            altLeft--;
            alt.calls++;
            const got = await fetchAltLines(sportKey, req, apiKey);
            if (!got.ok) continue;
            const altAt = new Date();
            for (const p of req.picks) {
              const u = planAltUpdate(p, got.event, altAt);
              if (u) {
                updates.set(p.id, u);
                alt.priced++;
              }
            }
          }
        }
      }

      let priced = 0;
      const unpriced: Partial<Record<EvUnavailableReason, number>> = {};
      for (const p of picks) {
        const update = updates.get(p.id)!;
        if (update.evUnavailableReason) unpriced[update.evUnavailableReason] = (unpriced[update.evUnavailableReason] ?? 0) + 1;
        else priced++;
        summary.written += await writeBack(p, update, badgeChanged);
      }
      summary.sports.push({ sportKey, picks: picks.length, result: "ok", games: fetched.games.length, priced, unpriced, ...(alt ? { alt } : {}) });
    } catch (err) {
      summary.sports.push({ sportKey, picks: picks.length, result: "error: " + (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    }
  }
  // One bust per user per run, only for users whose visible badge changed (never per pick; never the dashboard tag).
  summary.badgeChangedUsers = badgeChanged.size;
  revalidatePicksTagOnly(badgeChanged);
  return summary;
}
