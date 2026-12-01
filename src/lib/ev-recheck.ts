// The pure decisions of the ev-check cron (server/data/ev-check.ts): what one request asks the Odds API for, and what
// one claimed pick is written back with. No I/O here.
import { totalSideFromText } from "./bet-line";
import { checkEv, evSpecForPick, recheckStatus, type EvEvent, type EvMarketKey, type EvStatus } from "./ev";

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

// One request for one sport covering every due game: bounded to the due start times (a minute either side) so the
// response carries only those games.
export function evOddsUrl(args: { baseUrl: string; sportKey: string; apiKey: string; markets: EvMarketKey[]; gameTimes: Date[] }): string {
  const times = args.gameTimes.map((d) => d.getTime());
  const from = new Date(Math.min(...times) - 60_000);
  const to = new Date(Math.max(...times) + 60_000);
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

// The columns one claimed pick is written back with. `event` is that pick's game in the pick's own home/away
// orientation, or null when the request failed to carry it. A check that produces no number changes no EV number
// and keeps the status; it still records the line the market moved to, when that is known.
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
};

export function planEvUpdate(pick: ClaimedPick, event: EvEvent | null, now: Date): EvUpdate {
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
  };
}
