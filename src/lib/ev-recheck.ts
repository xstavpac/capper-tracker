// The pure decisions of the ev-check cron (server/data/ev-check.ts): what one request asks the Odds API for, and what
// one claimed pick is written back with. No I/O here.
import { totalSideFromText } from "./bet-line";
import { closestByTime } from "./dates";
import { checkEv, evSpecForPick, evUnavailableReasonFor, recheckStatus, type EvEvent, type EvMarketKey, type EvStatus, type EvUnavailableReason } from "./ev";
import { teamOrientation } from "./score-orientation";

export type EvCheckKind = "t20" | "t2";

// Pinnacle plus nine US books. The Odds API bills a `bookmakers` list per group of 10 as one region, so this costs
// exactly what one region does: 1 credit per market requested. Verified live 2026-12-01 (x-requests-last: 1 for h2h).
export const EV_BOOKMAKERS = [
  "pinnacle",
  "draftkings",
  "fanduel",
  "betmgm",
  "williamhill_us",
  "betrivers",
  "fanatics",
  "espnbet",
  "bovada",
  "betonlineag",
] as const;

// A run makes at most this many Odds API calls a day (each 1-3 credits). Normal days need ~20-80.
export const EV_DAILY_CALL_CAP = 120;

// A pick the cron claimed (the UPDATE ... RETURNING row).
export type ClaimedPick = {
  id: string;
  sportName: string;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  betType: string;
  period: string;
  pickedSide: string | null;
  betDetail: string | null;
  line: number | null;
  odds: number;
  evStatus: string;
  kind: EvCheckKind;
};

export function marketForPick(p: Pick<ClaimedPick, "betType" | "period" | "pickedSide" | "betDetail" | "line">): EvMarketKey | null {
  return (
    evSpecForPick({
      betType: p.betType,
      period: p.period,
      pickedSide: p.pickedSide,
      totalSide: p.betType === "TOTAL" ? totalSideFromText(p.betDetail) : null,
      line: p.line,
    })?.market ?? null
  );
}

// Only the markets the claimed picks need, in a fixed order: each one is a credit.
export function marketsForPicks(picks: Pick<ClaimedPick, "betType" | "period" | "pickedSide" | "betDetail" | "line">[]): EvMarketKey[] {
  const need = new Set<EvMarketKey>();
  for (const p of picks) {
    const m = marketForPick(p);
    if (m) need.add(m);
  }
  return (["h2h", "spreads", "totals"] as const).filter((m) => need.has(m));
}

// The Odds API wants second precision, no milliseconds.
const apiTime = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

// How far an Odds API event's commence_time may sit from our stored gameTime and still be that game. The Odds API
// lists NBA / NHL games at the scheduled time + ~10 min (00:10Z vs our 00:00Z), and moves NCAAB starts a few minutes
// near tip (00:00 -> 00:05Z). A minute either side (the old bound) returned no NBA/NHL games at all.
export const EV_EVENT_WINDOW_MIN = { before: 15, after: 30 } as const;

// One request for one sport covering every due game: bounded to the due start times (EV_EVENT_WINDOW_MIN around
// them) so the response carries only those games.
export function evOddsUrl(args: { baseUrl: string; sportKey: string; apiKey: string; markets: EvMarketKey[]; gameTimes: Date[] }): string {
  const times = args.gameTimes.map((d) => d.getTime());
  const from = new Date(Math.min(...times) - EV_EVENT_WINDOW_MIN.before * 60_000);
  const to = new Date(Math.max(...times) + EV_EVENT_WINDOW_MIN.after * 60_000);
  const params = new URLSearchParams({
    apiKey: args.apiKey,
    bookmakers: EV_BOOKMAKERS.join(","),
    markets: args.markets.join(","),
    oddsFormat: "american",
    commenceTimeFrom: apiTime(from),
    commenceTimeTo: apiTime(to),
  });
  return `${args.baseUrl}/sports/${args.sportKey}/odds/?${params.toString()}`;
}

// The odds event that is this pick's game, from one sport's response.
//   - team pair in either orientation (neutral sites), commence_time inside EV_EVENT_WINDOW_MIN of the pick's
//     gameTime, nearest start wins (the same-orientation listing on a tie); returned in the pick's orientation.
//   - live-odds guard: a matched event whose commence_time is at or before `now` is discarded. In-game odds are
//     never recorded as a T-20 or closing number.
export type EvMatchEvent = EvEvent & { commenceTime: string };
export type EvMatch<E extends EvMatchEvent> = { ok: true; event: E } | { ok: false; reason: "window_no_event" | "event_unmatched" | "event_started" };

export function matchEvEvent<E extends EvMatchEvent>(
  events: E[],
  pick: { homeTeam: string; awayTeam: string; gameTime: Date },
  sportKey: string,
  now: Date
): EvMatch<E> {
  if (events.length === 0) return { ok: false, reason: "window_no_event" };
  const start = pick.gameTime.getTime();
  const from = start - EV_EVENT_WINDOW_MIN.before * 60_000;
  const to = start + EV_EVENT_WINDOW_MIN.after * 60_000;
  const same: E[] = [];
  const reversed: E[] = [];
  for (const e of events) {
    const t = Date.parse(e.commenceTime);
    if (!(t >= from && t <= to)) continue;
    const o = teamOrientation(e, pick, sportKey);
    if (o === "same") same.push(e);
    else if (o === "reversed") reversed.push(e);
  }
  const candidates = [...same, ...reversed];
  if (candidates.length === 0) return { ok: false, reason: "event_unmatched" };
  const best = closestByTime(candidates, (e) => Date.parse(e.commenceTime), start);
  if (Date.parse(best.commenceTime) <= now.getTime()) return { ok: false, reason: "event_started" };
  return { ok: true, event: same.includes(best) ? best : { ...best, homeTeam: best.awayTeam, awayTeam: best.homeTeam } };
}

// The columns one claimed pick is written back with. `event` is that pick's game in the pick's own home/away
// orientation, or null when there is none (`missReason` says why). A check that produces no number changes no EV
// number and keeps the status; it still records the line the market moved to, when that is known, and why it had
// no number (evUnavailableReason; null again once a check prices the pick).
export type EvUpdate = {
  evStatus: EvStatus;
  evCurrentPct?: number;
  evFairProb?: number;
  evSource?: "pinnacle" | "consensus";
  evSharpOdds?: number | null;
  evSharpLine?: number | null;
  evCheckedAt?: Date;
  // T-2 only: the closing snapshot (null when the closing check had no number).
  evClosePct?: number | null;
  evUnavailableReason?: EvUnavailableReason | null;
};

export function planEvUpdate(pick: ClaimedPick, event: EvEvent | null, now: Date, missReason: EvUnavailableReason = "event_unmatched"): EvUpdate {
  const prev = (pick.evStatus as EvStatus) ?? "unavailable";
  const spec = evSpecForPick({
    betType: pick.betType,
    period: pick.period,
    pickedSide: pick.pickedSide,
    totalSide: pick.betType === "TOTAL" ? totalSideFromText(pick.betDetail) : null,
    line: pick.line,
  });
  const result = spec && event ? checkEv(event, spec, pick.odds) : null;
  const closing = pick.kind === "t2" ? { evClosePct: result?.ok ? result.pct : null } : {};
  if (!result || !result.ok) {
    return {
      evStatus: recheckStatus(prev, null),
      ...(result && !result.ok && result.sharpLine !== null ? { evSharpLine: result.sharpLine } : {}),
      ...closing,
      evUnavailableReason: result ? evUnavailableReasonFor(result.reason) : !spec ? "market_missing" : missReason,
    };
  }
  return {
    evStatus: recheckStatus(prev, result.pct),
    evCurrentPct: result.pct,
    evFairProb: result.fairProb,
    evSource: result.source,
    evSharpOdds: result.sharpOdds === null ? null : Math.round(result.sharpOdds),
    evSharpLine: result.sharpLine,
    evCheckedAt: now,
    ...closing,
    evUnavailableReason: null,
  };
}
