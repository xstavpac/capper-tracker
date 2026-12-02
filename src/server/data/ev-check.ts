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
import { checkEv, EV_T20_WINDOW_MIN, EV_T2_WINDOW_MIN, evSpecForPick, evUnavailableReasonFor, type EvUnavailableReason } from "@/lib/ev";
import type { EvImportFields } from "@/lib/ev-stamp";
import { EV_DAILY_CALL_CAP, evOddsUrl, marketsForPicks, matchEvEvent, planEvUpdate, type ClaimedPick, type EvCheckKind, type EvUpdate } from "@/lib/ev-recheck";
import { LIVE_SPORTS, ODDS_API_BASE_URL, readOddsApiCredits, resolveOddsGame, type OddsGame, type OddsLoader } from "@/server/data/odds";
import { getLatestCreditUsageLevel, persistOddsApiUsage } from "@/server/data/odds-api-usage";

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

type ClaimRow = Omit<ClaimedPick, "kind">;

const CLAIM_RETURNING = Prisma.sql`
  RETURNING p."id", s."name" AS "sportName", p."homeTeam", p."awayTeam", p."gameTime", p."betType"::text AS "betType",
    p."period"::text AS "period", p."pickedSide"::text AS "pickedSide", p."betDetail", p."line", p."odds", p."evStatus"`;

// Stamps the check as done BEFORE any request, and returns exactly the picks this run stamped.
export async function claimDuePicks(now: Date): Promise<ClaimedPick[]> {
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
  const tag = (kind: EvCheckKind) => (r: ClaimRow): ClaimedPick => ({ ...r, kind });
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
};

export type EvRunSummary = {
  claimed: number;
  written: number;
  sports: EvSportSummary[];
};

// Everything after a non-empty readDueSlots. Each sport is independent: one failing never stops another.
export async function runEvChecks(now: Date): Promise<EvRunSummary> {
  const claimed = await claimDuePicks(now);
  const bySport = new Map<string, ClaimedPick[]>();
  for (const p of claimed) {
    const sportKey = LIVE_SPORTS.find((s) => s.label.toUpperCase() === p.sportName.toUpperCase())?.key;
    if (!sportKey) continue; // the insert never gives EV to a sport with no odds feed; nothing to do
    bySport.set(sportKey, [...(bySport.get(sportKey) ?? []), p]);
  }

  const summary: EvRunSummary = { claimed: claimed.length, written: 0, sports: [] };
  for (const [sportKey, picks] of bySport) {
    try {
      const fetched = await fetchSportOdds(sportKey, picks, now);
      if (!fetched.ok) {
        if (fetched.retry) await releaseClaims(picks, now);
        else for (const p of picks) summary.written += await writeEvUpdate(p.id, { evUnavailableReason: "request_failed" });
        summary.sports.push({
          sportKey,
          picks: picks.length,
          result: fetched.reason + (fetched.retry ? " (released)" : ""),
          ...(fetched.retry ? {} : { priced: 0, unpriced: { request_failed: picks.length } }),
        });
        continue;
      }
      const writeAt = new Date();
      let priced = 0;
      const unpriced: Partial<Record<EvUnavailableReason, number>> = {};
      for (const p of picks) {
        const match = matchEvEvent(fetched.games, p, sportKey, writeAt);
        const update = match.ok ? planEvUpdate(p, match.event, writeAt) : planEvUpdate(p, null, writeAt, match.reason);
        if (update.evUnavailableReason) unpriced[update.evUnavailableReason] = (unpriced[update.evUnavailableReason] ?? 0) + 1;
        else priced++;
        summary.written += await writeEvUpdate(p.id, update);
      }
      summary.sports.push({ sportKey, picks: picks.length, result: "ok", games: fetched.games.length, priced, unpriced });
    } catch (err) {
      summary.sports.push({ sportKey, picks: picks.length, result: "error: " + (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    }
  }
  return summary;
}
