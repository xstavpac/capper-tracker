// A capper's MLP: any line with the word "MLP" in it is ONE bet in the capper's record, whatever its leg count, bet
// types or leagues. It is stored as one picks row (betType MLP) with its legs in the legs table (pickId), never as a
// parlay_bets row and never split into single picks.
//
// This file holds the rules every layer shares - pure and client-safe:
//   - how an MLP line is recognized and cut into legs (the parser applies it, lib/parse-catalog.ts)
//   - the pick row's placeholder teams (an MLP is on no one game, so it sits on no game card)
//   - its price: the price written for the MLP, else the combined price of its legs
//   - how its legs settle it: any loss = LOSS; a pushed or cancelled leg drops out and the rest settle it at their own
//     combined price; every leg pushed or cancelled = PUSH (resolveParlayStatus, the rule parlays already use)
import type { BetType } from "@prisma/client";
import { combineOdds } from "@/lib/parlay/combine-odds";
import { resolveParlayStatus, type LegGradeStatus } from "@/lib/parlay/parlay-status";

export const MLP_BET_TYPE = "MLP" as const satisfies BetType;

// Every bet type a single game's pick can have: what an import item, a leg and every per-game reader take.
export type SingleBetType = Exclude<BetType, "MLP">;

export function isMlpBetType(betType: string): betType is "MLP" {
  return betType === MLP_BET_TYPE;
}

// The pick row's teams. An MLP has no one game: "-" is the same no-game placeholder an unresolvable single uses
// (bulk-import-core.ts resolveGameAndOdds), so it matches no game card, no live score and no final.
export const MLP_AWAY_TEAM = "-";
export function mlpHomeTeam(legCount: number): string {
  return legCount + "-leg MLP";
}

// The word itself, anywhere in the line, any case. Not inside another word ("MLPicks" is not an MLP).
export const MLP_WORD_RE = /\bmlp\b/i;

// The MLP token and what can follow it for the whole bet: units ("MLP 2u", "mlp (2u)", "MLP 2 units") and a price
// ("MLP +250", "MLP (+250)"), in either order. Group 1 = units, group 2 = price, groups 3/4 the same in the other order.
const MLP_TOKEN_RE =
  /[([]?\bmlp\b[)\]]?\.?(?:\s*\(?\s*(\d+(?:\.\d+)?)\s*u(?:nits?)?\s*\)?(?:\s*\(?\s*([+-]\d{3,6})\s*\)?)?|\s*\(?\s*([+-]\d{3,6})\s*\)?(?:\s*\(?\s*(\d+(?:\.\d+)?)\s*u(?:nits?)?\s*\)?)?)?\s*:?/i;

export type MlpLineParts = {
  // The line without the MLP token and what was written for the whole bet.
  body: string;
  units: number | null;
  // The price written for the whole MLP ("+250"), or null - then the price is the legs' combined price.
  odds: number | null;
};

// Takes the MLP token (and the units / price written with it) out of a line. null when the line has no MLP word.
export function splitMlpToken(line: string): MlpLineParts | null {
  if (!MLP_WORD_RE.test(line)) return null;
  const m = MLP_TOKEN_RE.exec(line);
  if (!m) return null;
  const units = m[1] ?? m[4];
  const odds = m[2] ?? m[3];
  const body = (line.slice(0, m.index) + " " + line.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
  return { body, units: units ? parseFloat(units) : null, odds: odds ? parseInt(odds, 10) : null };
}

// A same-game leg written with no team ("49ers +10.5 + Over 42.5 MLP"): a bare total. It borrows the team of the leg
// before it ("49ers Over 42.5"), which the parser reads as that game's full-game total. Only a bare over/under with a
// number (and maybe a price) - anything else is left as written.
const BARE_TOTAL_RE = /^(?:over|under|o|u)\s*\d+(?:\.\d+)?(?:\s*\(?[+-]\d{3,6}\)?)?$/i;
// A word that starts a leg's market: "+10.5", "-150", "42.5", "ML", "Over", "o47", "(-110)". "49ers" is not one.
const MARKET_WORD_RE = /^(?:[+-]\d|\d+(?:\.\d+)?$|pk$|pick'?em$|ml$|moneyline$|over$|under$|[ou]\d|spread$|\()/i;

// The leading words of the leg before, up to its market: "49ers +10.5" -> "49ers", "Eagles ML -150" -> "Eagles".
export function withBorrowedTeam(leg: string, previousLeg: string | null): string {
  if (!previousLeg || !BARE_TOTAL_RE.test(leg.trim())) return leg;
  const words = previousLeg.trim().split(/\s+/);
  const cut = words.findIndex((w) => MARKET_WORD_RE.test(w));
  const team = (cut < 0 ? words : words.slice(0, cut)).join(" ");
  return team ? team + " " + leg.trim() : leg;
}

// Pick.odds is an Int column. A price past this is not storable (and is not a bet anyone posts).
const MAX_STORABLE_ODDS = 2_000_000_000;

// The MLP's price: the price written for it, else the legs' combined price, rounded to a whole American price.
// null when it can't be priced (a leg with no recorded price, or past what the column holds).
export function mlpPrice(statedOdds: number | null, legOdds: readonly (number | null)[]): number | null {
  if (statedOdds !== null) return Math.abs(statedOdds) >= 100 ? statedOdds : null;
  return combinedLegPrice(legOdds);
}

// The legs' combined price. null when any leg has no price recorded at its exact line and side (Leg.odds null): a
// combined price is never made up from part of the legs.
export function combinedLegPrice(legOdds: readonly (number | null)[]): number | null {
  if (legOdds.length === 0 || legOdds.some((o) => o === null)) return null;
  const c = combineOdds(legOdds.map((odds) => ({ odds: odds as number })));
  if (c.status !== "AVAILABLE") return null;
  const rounded = Math.round(c.american);
  return Math.abs(rounded) >= 100 && Math.abs(rounded) <= MAX_STORABLE_ODDS ? rounded : null;
}

// A leg's stored price from how the import priced it (bulk-import-core.ts resolveGameAndOdds): the price the capper
// wrote on the leg (STATED), or the market's price at the leg's exact line and side (MARKET - that resolver never
// prices an alt line off the main line). DEFAULTED is the -110 placeholder for "no price found": the leg stores NULL.
export function mlpLegOdds(odds: number, oddsSource: "STATED" | "MARKET" | "DEFAULTED"): number | null {
  return oddsSource === "DEFAULTED" ? null : odds;
}

// An MLP with no price written for it whose legs can't all be priced: the same -110 placeholder an unpriced single
// pick gets, marked DEFAULTED (not a real price - lib/odds-source.ts).
export const MLP_DEFAULTED_ODDS = -110;

// odds null: no price recorded for that leg at its exact line and side.
export type MlpLegState = { status: LegGradeStatus; odds: number | null };

// What the legs say about the MLP: its status (null = still waiting on a leg), and - when it won with a pushed or
// cancelled leg among them - the price it is repriced to, the combined price of the legs that won. repricedOdds is null
// when the price stands - also when a winning leg has no recorded price, so the MLP keeps its stated price.
export function settleMlp(legs: readonly MlpLegState[]): { status: LegGradeStatus | null; repricedOdds: number | null } {
  const status = resolveParlayStatus(legs.map((l) => l.status));
  if (status !== "WIN") return { status, repricedOdds: null };
  const dropped = legs.some((l) => l.status === "PUSH" || l.status === "CANCELLED");
  if (!dropped) return { status, repricedOdds: null };
  return { status, repricedOdds: combinedLegPrice(legs.filter((l) => l.status === "WIN").map((l) => l.odds)) };
}
