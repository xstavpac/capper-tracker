// A MARKET leg (a sportsbook line swapped in from the Swap modal's "Unendorsed Hedge Options"; market-lines.ts
// marketSwapPick) on its way to FanDuel. Pure and client-safe.
//
// It has no pick row, so Send to FanDuel can't name it by pick id alone. Like a Hybrid leg (hybrid-link.ts), the
// browser names the bet - its id says event / market / side / point - plus the game it is shown under and its price;
// the server reads nothing from the DB for it. Nothing in it is trusted further than that: the FanDuel match is made
// against FanDuel's own listing (buildFanDuelLink), and the betslip link is built from FanDuel's own ids.
import type { FanDuelLegInput } from "@/lib/parlay/fanduel-link";
import { isMarketPickId, marketBetFields, parseMarketPickId } from "@/lib/parlay/market-lines";

// One MARKET leg of the request: its id, its game and its price.
export type MarketLegRequest = { pickId: string; leagueName: string; homeTeam: string; awayTeam: string; gameTime: string; odds: number };
export type FanDuelLinkRequestBody = { pickIds: string[]; marketLegs?: MarketLegRequest[] };

type LegForRequest = { pickId: string; odds?: number; ticket?: { leagueName: string; homeTeam: string; awayTeam: string; gameTime: string } };

// The request body: every leg's id, and each MARKET leg's game and price (none: the body is what it always was).
export function fanDuelLinkRequest(legs: readonly LegForRequest[]): FanDuelLinkRequestBody {
  const pickIds = legs.map((l) => l.pickId);
  const marketLegs = legs.flatMap((l) =>
    isMarketPickId(l.pickId) && l.ticket && l.odds !== undefined
      ? [{ pickId: l.pickId, leagueName: l.ticket.leagueName, homeTeam: l.ticket.homeTeam, awayTeam: l.ticket.awayTeam, gameTime: l.ticket.gameTime, odds: l.odds }]
      : []
  );
  return marketLegs.length > 0 ? { pickIds, marketLegs } : { pickIds };
}

const MAX_TEXT = 120;
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim().length > 0 && v.length <= max ? v : null);
const americanOdds = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && Math.abs(v) >= 100 && Math.abs(v) <= 1_000_000 ? v : null);

// The request's MARKET legs, strictly: each id a real market id among `pickIds`, a known league, teams, a time and a
// price. Anything off: null (the whole request is refused). Absent: none.
export function parseMarketLegRequests(raw: unknown, pickIds: readonly string[], leagues: ReadonlySet<string>): MarketLegRequest[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > pickIds.length) return null;
  const out: MarketLegRequest[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (typeof r !== "object" || r === null || Array.isArray(r)) return null;
    const o = r as Record<string, unknown>;
    const pickId = str(o.pickId, 64);
    const leagueName = str(o.leagueName, 40);
    const homeTeam = str(o.homeTeam, MAX_TEXT);
    const awayTeam = str(o.awayTeam, MAX_TEXT);
    const gameTime = str(o.gameTime, 40);
    const odds = americanOdds(o.odds);
    if (!pickId || !parseMarketPickId(pickId) || !pickIds.includes(pickId) || seen.has(pickId)) return null;
    if (!leagueName || !leagues.has(leagueName) || !homeTeam || !awayTeam || !gameTime || Number.isNaN(new Date(gameTime).getTime()) || odds === null) return null;
    seen.add(pickId);
    out.push({ pickId, leagueName, homeTeam, awayTeam, gameTime, odds });
  }
  return out;
}

// The leg buildFanDuelLink matches, as a pick row would give it: full game, the side by team, its price a MARKET one.
export function marketFanDuelLegInput(leg: MarketLegRequest, sportKey: string | null): FanDuelLegInput | null {
  const parsed = parseMarketPickId(leg.pickId);
  if (!parsed) return null;
  const f = marketBetFields(parsed.bet, leg.homeTeam, leg.awayTeam);
  return {
    pickId: leg.pickId,
    sportKey,
    leagueName: leg.leagueName,
    betType: f.betType,
    period: "FULL_GAME",
    betDetail: f.betDetail,
    pickedSide: f.pickedSide,
    sideTeams: null,
    line: f.line,
    playerName: null,
    propMarket: null,
    homeTeam: leg.homeTeam,
    awayTeam: leg.awayTeam,
    gameTime: leg.gameTime,
    odds: leg.odds,
    oddsSource: "MARKET",
    onBoard: true,
  };
}
