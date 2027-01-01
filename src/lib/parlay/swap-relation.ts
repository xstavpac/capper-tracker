// How one bet relates to another on its game. The one hedge / partial rule: the Swap modal's tabs read swapRelation,
// and My Parlays' Hedged / Partial coverage badges read isHedge (exposure.ts). Pure and client-safe.
//
//   PRIMARY          the same bet: the same team (any line, market or period) for a side leg; the same direction of the
//                    same total (other numbers); the same player, stat and direction (other lines).
//   HEDGE            wins in EVERY final result where the leg loses, on the same quantity and period. A push is not a
//                    win. Overlap beyond that (a middle) is fine: Alabama +11.5 hedges Houston -10.5, Under 143.5
//                    hedges Over 140.5. A result the leg pushes on is not a loss: Alabama +10 hedges Houston -10.
//   PARTIAL          a same-game pick that wins in some of the outcomes where the leg loses (see "Partial" below), and
//                    every other pick on the leg's game, readable or not (sameGameOnly, below).
//   OTHER_GAME       a pick on another game. Only these go to the Other games tab.
//
// Every bet is read as ONE quantity and a direction (betShape):
//   MARGIN      ML / spread, as the HOME team's final margin m (whole numbers). A home bet at spread s wins when
//               m > -s ("UP" at k = -s); an away bet when m < s ("DOWN" at k = s). An ML is a spread of 0. A level
//               result (m = 0) is its own result wherever one can happen: any single period, and an NFL game. In a 3-way
//               (REGULATION) moneyline it is not a push: both teams lose and the draw ("LEVEL") wins.
//   TOTAL       a GAME total: Over "UP", Under "DOWN" at its line. Never attached to a team, whatever the capper's text
//               names ("Bulls under 230.5" is the game's Under 230.5). NRFI / YRFI is the first inning's total at 0.5.
//   TEAM_TOTAL  one team's total.
//   PLAYER      one player's stat (describeProp). A yes / no market (anytime TD) is an Over 0.5.
// Each also has its period.
//
// Hedge and partial coverage are decided by outcomes, never by name: every whole-number result around the two
// numbers is graded for both bets (win / push / lose).
//
// Partial: the candidate's direction pushes a quantity toward the leg's LOSING outcomes, on
//   - the same quantity, the other direction, short of a full hedge (Nets ML for Bulls -3.5; Over 232.5 for Under 230.5);
//   - or a LINKED quantity (LINKS below): one that is part of the other or moves with it - a team total in the game
//     total, a team total in the margin (home +, away -), a period in the full game, a player's linked stats
//     (receptions / receiving yards ...). The candidate's direction is carried through the link's sign.
//   - a side (MARGIN) and a game total, either way round, count in BOTH directions (the user's cross-market rule: a game
//     O/U can be partial coverage for an ML / spread leg and vice versa).
// Everything else on the leg's game (the user's rule, Dec 20 2026: "Other games" means other games): a same-game pick
// that is neither PRIMARY, HEDGE nor structural PARTIAL is still PARTIAL, marked sameGameOnly - a prop on a game-line
// leg, a game line on a prop leg, a line moving with the leg, anything unreadable. No structural link backs those, so
// they follow the Bet Types filter like any pick (only structural coverage reaches past it).
import { describePick, describeProp, sameGame, samePropPlayer, type ParlayCandidate, type PropDescription } from "@/lib/parlay/relationship-classifier";
import { derivePickSide } from "@/lib/pick-side";
import { threeWayWording } from "@/lib/nhl-three-way";
import { gradeLine, sidesOpposition, overUnderOpposition, overUnderPushNote, sidesPushNote, type Grade, type Opposition } from "@/lib/parlay/opposition";

export type SwapRelation = "PRIMARY" | "HEDGE" | "PARTIAL" | "OTHER_GAME";
// The Partial tab's market tier: 1 moneylines, 2 spreads, 3 game over / unders, 4 team totals, 5 props and exotics.
export type MarketTier = 1 | 2 | 3 | 4 | 5;
// sameGameOnly: a PARTIAL row that is there only because it is on the leg's game (no structural link).
// middle: on a HEDGE that middles, where both win ("Ole Miss by 1–6", "total 70") - the Swap Hedge tab's Middle tag.
export type SwapRelationResult = { rel: SwapRelation; tier: MarketTier; note?: string; sameGameOnly?: true; middle?: string };

// LEVEL: the draw of a 3-way moneyline.
type Orient = "UP" | "DOWN" | "LEVEL";
type OkProp = Extract<PropDescription, { status: "OK" }>;
type Team = "HOME" | "AWAY";
type Quantity =
  | { kind: "MARGIN"; period: string }
  | { kind: "TOTAL"; period: string }
  | { kind: "TEAM_TOTAL"; period: string; team: Team }
  | { kind: "PLAYER"; period: string; market: string; prop: OkProp; team: Team | null; candidate: ParlayCandidate };
// tie: a level margin is a possible result. threeWay: nothing pushes (a level result loses for both teams).
export type BetShape = { q: Quantity; orient: Orient; k: number; side?: Team; spread?: number; tie?: true; threeWay?: true };

// The period NRFI / YRFI is read at: the first inning, inside the first five (FIRST_HALF) and the game.
const FIRST_INNING = "FIRST_INNING";

export function marketTier(betType: string): MarketTier {
  if (betType === "MONEYLINE") return 1;
  if (betType === "SPREAD") return 2;
  if (betType === "TOTAL") return 3;
  if (betType === "TEAM_TOTAL") return 4;
  return 5;
}

// The bet as one quantity and a direction, or null when it can't be read (never guessed).
export function betShape(c: ParlayCandidate): BetShape | null {
  const p = c.pick;
  const g = c.game;
  if (p.betType === "PLAYER_PROP") {
    const d = describeProp(p, g.sportName);
    if (d.status !== "OK") return null;
    const side = derivePickSide({ betType: "MONEYLINE", betDetail: p.betDetail }, g, g.sportName);
    return { q: { kind: "PLAYER", period: p.period, market: d.market, prop: d, team: side, candidate: c }, orient: d.direction === "OVER" ? "UP" : "DOWN", k: d.line ?? 0.5 };
  }
  if (p.betType === "MONEYLINE" || p.betType === "SPREAD") {
    // REGULATION is the 3-way moneyline only (as grading has it).
    const threeWay = p.period === "REGULATION";
    if (threeWay && p.betType !== "MONEYLINE") return null;
    if (threeWay && threeWayWording(p.betDetail) === "DRAW") return { q: { kind: "MARGIN", period: p.period }, orient: "LEVEL", k: 0, tie: true, threeWay };
    // The text first; when it names no side (a short or other school name: "USC +6.5", "Brigham Young Cougars
    // +17.5"), the side the board already worked out for the pick (PickInput.side). Neither: unreadable.
    const side = derivePickSide({ betType: p.betType, betDetail: p.betDetail }, g, g.sportName) ?? p.side ?? null;
    if (!side) return null;
    let s = 0;
    if (p.betType === "SPREAD") {
      const d = describePick(p, g);
      if (d.line === null || !Number.isFinite(d.line)) return null;
      s = d.line;
    }
    const shape: BetShape = { q: { kind: "MARGIN", period: p.period }, orient: side === "HOME" ? "UP" : "DOWN", k: side === "HOME" ? -s : s, side, spread: s };
    if (p.period !== "FULL_GAME" || g.sportName.toUpperCase() === "NFL") shape.tie = true;
    if (threeWay) shape.threeWay = true;
    return shape;
  }
  if (p.betType === "TOTAL" || p.betType === "TEAM_TOTAL" || p.betType === "NRFI") {
    const d = describePick(p, g);
    if (d.status !== "OK" || (d.direction !== "OVER" && d.direction !== "UNDER")) return null;
    const orient: Orient = d.direction === "OVER" ? "UP" : "DOWN";
    if (p.betType === "NRFI") return { q: { kind: "TOTAL", period: FIRST_INNING }, orient, k: 0.5 };
    if (d.line === null || !Number.isFinite(d.line)) return null;
    if (p.betType === "TOTAL") return { q: { kind: "TOTAL", period: p.period }, orient, k: d.line };
    const team: Team | null = d.teamTarget === g.homeTeam ? "HOME" : d.teamTarget === g.awayTeam ? "AWAY" : null;
    if (!team) return null;
    return { q: { kind: "TEAM_TOTAL", period: p.period, team }, orient, k: d.line };
  }
  return null;
}

// Whether one period lies inside the other (or they are the same): the full game holds every period, a half holds its
// quarters, the first five innings (FIRST_HALF in baseball) hold the first inning.
const INSIDE: Record<string, readonly string[]> = {
  FIRST_HALF: ["FIRST_QUARTER", "SECOND_QUARTER", FIRST_INNING],
  SECOND_HALF: ["THIRD_QUARTER", "FOURTH_QUARTER"],
};
export function periodsNested(a: string, b: string): boolean {
  if (a === b || a === "FULL_GAME" || b === "FULL_GAME") return true;
  return (INSIDE[a] ?? []).includes(b) || (INSIDE[b] ?? []).includes(a);
}

// One player's stats that rise and fall together: a count and its yards, a combo and its parts, a goal and its shots.
// Unordered pairs, same player only.
const LINKED_STATS: readonly [string, string][] = [
  ["RECEPTIONS", "REC_YDS"],
  ["RUSH_ATTEMPTS", "RUSH_YDS"],
  ["PASS_COMPLETIONS", "PASS_YDS"],
  ["PASS_ATTEMPTS", "PASS_YDS"],
  ["PASS_TDS", "PASS_YDS"],
  ["RUSH_REC_YDS", "RUSH_YDS"],
  ["RUSH_REC_YDS", "REC_YDS"],
  ["PASS_RUSH_YDS", "PASS_YDS"],
  ["PASS_RUSH_YDS", "RUSH_YDS"],
  ["TD", "TD_COUNT"],
  ["POINTS_REBOUNDS_ASSISTS", "POINTS"],
  ["POINTS_REBOUNDS_ASSISTS", "REBOUNDS"],
  ["POINTS_REBOUNDS_ASSISTS", "ASSISTS"],
  ["POINTS_REBOUNDS", "POINTS"],
  ["POINTS_REBOUNDS", "REBOUNDS"],
  ["POINTS_ASSISTS", "POINTS"],
  ["POINTS_ASSISTS", "ASSISTS"],
  ["REBOUNDS_ASSISTS", "REBOUNDS"],
  ["REBOUNDS_ASSISTS", "ASSISTS"],
  ["THREES_MADE", "POINTS"],
  ["DEFENSIVE_REBOUNDS", "REBOUNDS"],
  ["ANYTIME_GOAL", "SHOTS_ON_GOAL"],
  ["ANYTIME_GOAL", "POINTS"],
  ["HITS", "TOTAL_BASES"],
  ["HOME_RUNS", "TOTAL_BASES"],
  ["HOME_RUNS", "RBIS"],
  ["HOME_RUNS", "RUNS"],
  ["STRIKEOUTS", "OUTS_RECORDED"],
];
export function statsLinked(a: string, b: string): boolean {
  return LINKED_STATS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

// Two props on one player: the names match and the teams don't say otherwise; overlapping names ("Williams" /
// "Jalen Williams") need both teams known and equal. Anything less is two players (never guessed as one).
function samePlayer(a: Extract<Quantity, { kind: "PLAYER" }>, b: Extract<Quantity, { kind: "PLAYER" }>): boolean {
  if (!samePropPlayer(a.prop, b.prop)) return false;
  if (a.team !== null && b.team !== null && a.team !== b.team) return false;
  return a.prop.player === b.prop.player || (a.team !== null && a.team === b.team);
}

function sameQuantity(a: Quantity, b: Quantity): boolean {
  if (a.kind !== b.kind || a.period !== b.period) return false;
  if (a.kind === "TEAM_TOTAL" && b.kind === "TEAM_TOTAL") return a.team === b.team;
  if (a.kind === "PLAYER" && b.kind === "PLAYER") return a.market === b.market && samePlayer(a, b);
  return true;
}

// How the candidate's quantity moves the leg's: +1 with it, -1 against it, 0 not linked, BOTH (a side against a game
// total: counted either way round).
type Link = 1 | -1 | 0 | "BOTH";
function link(a: Quantity, b: Quantity): Link {
  if (!periodsNested(a.period, b.period)) return 0;
  const kinds = new Set([a.kind, b.kind]);
  if (a.kind === "PLAYER" || b.kind === "PLAYER") {
    if (a.kind !== "PLAYER" || b.kind !== "PLAYER" || !samePlayer(a, b)) return 0;
    return a.market === b.market || statsLinked(a.market, b.market) ? 1 : 0;
  }
  if (a.kind === b.kind) {
    if (a.kind === "TEAM_TOTAL" && b.kind === "TEAM_TOTAL") return a.team === b.team ? 1 : 0;
    return 1;
  }
  if (kinds.has("TEAM_TOTAL") && kinds.has("TOTAL")) return 1;
  if (kinds.has("TEAM_TOTAL") && kinds.has("MARGIN")) {
    const tt = a.kind === "TEAM_TOTAL" ? a : (b as Extract<Quantity, { kind: "TEAM_TOTAL" }>);
    return tt.team === "HOME" ? 1 : -1;
  }
  if (kinds.has("MARGIN") && kinds.has("TOTAL")) {
    const total = a.kind === "TOTAL" ? a : b;
    return total.period === FIRST_INNING ? 0 : "BOTH";
  }
  return 0;
}

function graded(b: BetShape, x: number): Grade {
  if (b.orient === "LEVEL") return x === 0 ? "W" : "L";
  const g = gradeLine(b.orient, b.k, x);
  return b.threeWay && g === "P" ? "L" : g;
}
// Every whole-number result that matters for two bets on one quantity: a margin is 0 only where a level result can
// happen, a count is never negative.
function results(q: Quantity, a: BetShape, b: BetShape): number[] {
  const lo = Math.floor(Math.min(a.k, b.k)) - 3;
  const hi = Math.ceil(Math.max(a.k, b.k)) + 3;
  const out: number[] = [];
  for (let x = lo; x <= hi; x++) {
    if (q.kind === "MARGIN" ? x === 0 && !a.tie : x < 0) continue;
    out.push(x);
  }
  return out;
}

// How much of the leg's losing results the candidate wins: every one (a hedge), some (partial) or none.
function coverage(q: Quantity, leg: BetShape, cand: BetShape): "ALL" | "SOME" | "NONE" {
  const losses = results(q, leg, cand).filter((x) => graded(leg, x) === "L");
  const won = losses.filter((x) => graded(cand, x) === "W").length;
  return won === 0 ? "NONE" : won === losses.length ? "ALL" : "SOME";
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// The pair's outcome in words (opposition.ts): "Middle if Bulls wins by 4", "Both lose if ...", "Push on ...".
export function outcomeNote(o: Opposition): string | undefined {
  return o.middle ? capital(o.middle) : undefined;
}

// The note on a same-quantity hedge or partial row (a middle, where both lose, who pushes). A push-only pair says bet
// by bet who pushes where (opposition.ts overUnderPushNote / sidesPushNote): Under 151 and Over 152 never push together.
function sameQuantityNote(a: BetShape, b: BetShape, teamName: (side: Team) => string): { note?: string; middle?: string } {
  // A 3-way pair has no middle and no push.
  if (a.threeWay) return a.side && b.side ? { note: "Both lose if it's level after regulation" } : {};
  if (a.q.kind === "MARGIN" && a.side && b.side && a.side !== b.side) {
    const [ta, sa, tb, sb] = [teamName(a.side), a.spread ?? 0, teamName(b.side), b.spread ?? 0] as const;
    const push = sidesPushNote(ta, sa, tb, sb);
    if (push) return { note: push };
    const o = sidesOpposition(ta, sa, tb, sb);
    return noteOf(o);
  }
  const over = a.orient === "UP" ? a : b;
  const under = a.orient === "UP" ? b : a;
  const what = a.q.kind === "PLAYER" ? "the stat" : a.q.kind === "TEAM_TOTAL" ? "the team total" : "the total";
  const push = overUnderPushNote(over.k, under.k, a.q.kind === "PLAYER" ? "result" : "total");
  if (push) return { note: push };
  return noteOf(overUnderOpposition(over.k, under.k, what));
}
function noteOf(o: Opposition): { note?: string; middle?: string } {
  const note = outcomeNote(o);
  return { ...(note ? { note } : {}), ...(o.kind === "MIDDLE" && o.tag ? { middle: o.tag } : {}) };
}

function onSameGame(a: ParlayCandidate, b: ParlayCandidate): boolean {
  if (a.game.gameId && b.game.gameId) return a.game.gameId === b.game.gameId;
  return sameGame(a.game, b.game);
}

// `leg` is the leg being swapped, `cand` any pick it could become. `teamName` names a side in notes (the short name).
export function swapRelation(leg: ParlayCandidate, cand: ParlayCandidate, teamName: (side: Team, c: ParlayCandidate) => string = (side, c) => (side === "HOME" ? c.game.homeTeam : c.game.awayTeam)): SwapRelationResult {
  const tier = marketTier(cand.pick.betType);
  if (!onSameGame(leg, cand)) return { rel: "OTHER_GAME", tier };
  // Anything else on the leg's game is Partial coverage too, marked sameGameOnly (never Other games).
  const sameGameOther: SwapRelationResult = { rel: "PARTIAL", tier, sameGameOnly: true };
  const a = betShape(leg);
  const b = betShape(cand);
  if (!a || !b) return sameGameOther;

  if (sameQuantity(a.q, b.q)) {
    if (a.orient === b.orient) return { rel: "PRIMARY", tier };
    const covers = coverage(a.q, a, b);
    if (covers === "NONE") return sameGameOther;
    const rel = covers === "ALL" ? "HEDGE" : "PARTIAL";
    const { note, middle } = sameQuantityNote(a, b, (side) => teamName(side, leg));
    return { rel, tier, ...(note ? { note } : {}), ...(rel === "HEDGE" && middle ? { middle } : {}) };
  }
  // A side leg: the same team in another market or period is the same bet.
  if (a.q.kind === "MARGIN" && b.q.kind === "MARGIN" && a.side === b.side) return { rel: "PRIMARY", tier };

  const l = link(a.q, b.q);
  if (l === "BOTH") return { rel: "PARTIAL", tier };
  // A draw has no direction to carry into another quantity or period.
  if (l === 0 || a.orient === "LEVEL" || b.orient === "LEVEL") return sameGameOther;
  const carried: Orient = l === 1 ? b.orient : b.orient === "UP" ? "DOWN" : "UP";
  return carried !== a.orient ? { rel: "PARTIAL", tier } : sameGameOther;
}

// Whether `cand` is a full hedge of `leg` (the Swap Hedge tab's rule).
export const isHedge = (leg: ParlayCandidate, cand: ParlayCandidate): boolean => swapRelation(leg, cand).rel === "HEDGE";

// The Partial tab's order: market tier, full game before periods, then combined win % (best first). Stable.
export function partialOrder<R extends { tier: MarketTier; period: string; combinedWinPct?: number }>(rows: readonly R[]): R[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((x, y) => x.r.tier - y.r.tier || Number(x.r.period !== "FULL_GAME") - Number(y.r.period !== "FULL_GAME") || (y.r.combinedWinPct ?? -1) - (x.r.combinedWinPct ?? -1) || x.i - y.i)
    .map((x) => x.r);
}
