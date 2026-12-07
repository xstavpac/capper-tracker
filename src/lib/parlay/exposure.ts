// My Parlays' exposure engine: how the user's OPEN tickets overlap. Pure, client-safe, no DB reads. Information only:
// nothing in the generator, Hedge / Contrarian / Swap or Hybrid reads this to choose or order legs.
//
// Counted by tickets, never dollars. Every relationship comes from the existing classifiers, never re-derived here:
//   - exposure key = betKeyOf (selection.ts) without its line: the same game, period, market, side / direction, team
//     target, and player + stat for a prop. The same bet at two lines is one exposure key.
//   - side key (sideOf): a team in one game (any market, any period), or the Over / Under of one total (any line). A
//     prop's side is its exposure key (player + stat + direction). The tiles' side count and the generator's summary
//     read sideCounts.
//   - Stacked: one exposure key at 2+ different lines across open tickets (My Parlays' What's Going On only).
//   - Hedge: opposite sides of one game on two different open tickets - classifyPair R2 (side vs side, incl. an ML
//     against the other team's spread), R3 (over vs under of one total) and R6 (opposite directions across periods);
//     props through contrarianMatch (the same player and stat, the other direction; any line gap).
//     Every possible final margin / total is graded for both legs (a whole line landed on is a push), and the pair
//     reads as a middle (both win), both lose, a push (the only overlap) or "they can't both win" (opposition).
//     A tile splits them: Hedged = the exact opposite in the same market (exactOpposite); Partial hedge = any other,
//     plus a side (ML / spread) against a game total on the same game, either way round (sideVsGameTotal) - a tile
//     count only, never a Hedges entry.
//   - One counting rule: every count here - most riding on, the slot bar and its legend, the summary lines - is
//     perKeyCounts, keyed by that line-agnostic exposure key, and every ordering is `ranked`. A key's name lists every
//     line it counts ("Alabama +6 / +7"); a leg sent at another line is named at the sent line.
//   - Most riding on (biggestRisk): the key on the most tickets, or a TIE (every key sharing that count) - never one
//     picked from a tie.
//   - summaryLines: rule-written sentences (no AI): Heavy on (more than half the open parlays) and Watch (40% to
//     half), by count; Team (one team's ML + spread together, a summary only); Hedged; Stacked.
//   - "Eligible picks unused" is not here: the server works it out (server/data/my-parlays-eligible.ts).
//
// Cost: each bet is parsed once (parseBet, cached by its fields), the open legs are indexed by game, and one leg's
// tags compare it only with the legs on its own game - cached per bet on the Exposure, which the provider memoizes
// per open-ticket set. Nothing here reads the DB.
import { betKeyOf } from "@/lib/parlay/selection";
import { classifyPair, describePick, describeProp, sameGame, type ParlayCandidate, type PickDescription } from "@/lib/parlay/relationship-classifier";
import { contrarianMatch } from "@/lib/parlay/contrarian-match";
import { duplicateLine } from "@/lib/parlay/same-game-rules";
import { ticketState, type StatusSource, type Ticket } from "@/lib/parlay/my-parlays";
import { outcomeText, overUnderOpposition, sidesOpposition, type Opposition, type OppositionKind } from "@/lib/parlay/opposition";
import { shortTeamName } from "@/lib/pick-team-group";
import { periodLabel } from "@/lib/bet-line";

// ---------------------------------------------------------------------------
// One bet, from a saved leg or from a pick on the board / in the slip.
// ---------------------------------------------------------------------------
export type ExposureBet = {
  eventId: string;
  leagueName: string;
  homeTeam: string;
  awayTeam: string;
  gameTime: string;
  betType: string;
  period: string;
  betDetail: string | null;
  line: number | null;
  // FanDuel took another line than the text's: a prop's text still says the pick's line.
  lineAdjusted?: boolean;
};

// A pick as the board / slip / generator hold it (ExpanderPick's fields read here).
export type BoardBet = {
  gameId: string;
  leagueName: string;
  homeTeam: string;
  awayTeam: string;
  gameTime: string;
  betType: string;
  period: string;
  rawBetDetail: string | null;
  betDetail?: string;
  line: number | null;
};

export const boardBet = (p: BoardBet): ExposureBet => ({
  eventId: p.gameId,
  leagueName: p.leagueName,
  homeTeam: p.homeTeam,
  awayTeam: p.awayTeam,
  gameTime: p.gameTime,
  betType: p.betType,
  period: p.period,
  betDetail: p.rawBetDetail ?? p.betDetail ?? null,
  line: p.line,
});

const fmt = (n: number | null) => (n === null ? "" : String(n));

// A prop reads its line from its text. An adjusted prop's text carries the pick's line, so its text is rewritten to
// the sent one (the text's own number, first occurrence) - everything else reads `line` first already. The
// grading of a sent leg (server/data/sent-parlay-grading.ts) reads it the same way.
export function textAtLine(b: Pick<ExposureBet, "betType" | "period" | "betDetail" | "line" | "lineAdjusted" | "leagueName">): string | null {
  if (!b.lineAdjusted || b.betType !== "PLAYER_PROP" || b.line === null || !b.betDetail) return b.betDetail;
  const d = describeProp({ betType: b.betType, period: b.period, betDetail: b.betDetail, line: null }, b.leagueName);
  if (d.status !== "OK" || d.line === null || d.line === b.line) return b.betDetail;
  return b.betDetail.replace(String(d.line), String(b.line));
}

// How a line reads: a spread signed ("+7.5", "-3"), anything else as is.
export const lineText = (betType: string, line: number): string => (betType === "SPREAD" && line > 0 ? "+" + line : String(line));

// What a leg is called, at the line actually sent. A leg FanDuel took at another line keeps its pick's text ("Ball State
// over 136.5" sent at 135.5, "Minnesota +8.5" sent at +7.5): the text's own line is rewritten to the sent one, so two
// different lines never read the same. Display only - spreads and totals are matched and graded by `line` already.
export function labelAtLine(b: Pick<ExposureBet, "betType" | "period" | "betDetail" | "line" | "lineAdjusted" | "leagueName" | "homeTeam" | "awayTeam" | "gameTime" | "eventId">): string | null {
  if (b.betType === "PLAYER_PROP") return textAtLine(b);
  if (!b.lineAdjusted || b.line === null || !b.betDetail || (b.betType !== "SPREAD" && b.betType !== "TOTAL")) return b.betDetail;
  const d = describePick({ betType: b.betType, period: b.period, betDetail: b.betDetail, line: null }, { homeTeam: b.homeTeam, awayTeam: b.awayTeam, gameTime: new Date(b.gameTime), sportName: b.leagueName, gameId: b.eventId });
  if (d.status !== "OK" || d.line === null || d.line === b.line) return b.betDetail;
  // The text's number with its sign, if it has one ("+8.5", "-3", "136.5").
  const abs = String(Math.abs(d.line)).replace(".", "\\.");
  const at = new RegExp(`[+-]?${abs}(?![0-9])`);
  if (!at.test(b.betDetail)) return b.betDetail;
  return b.betDetail.replace(at, (m) => (/^[+-]/.test(m) || b.betType === "SPREAD" ? lineText(b.betType, b.line!) : String(b.line)));
}

export function candidateOf(b: ExposureBet): ParlayCandidate {
  return {
    pick: { betType: b.betType, period: b.period, betDetail: textAtLine(b), line: b.line },
    game: { homeTeam: b.homeTeam, awayTeam: b.awayTeam, gameTime: new Date(b.gameTime), sportName: b.leagueName, gameId: b.eventId },
  };
}

export function betKeyOfBet(b: ExposureBet): string {
  const key = betKeyOf({ gameId: b.eventId, betType: b.betType, period: b.period, rawBetDetail: textAtLine(b), line: b.line, homeTeam: b.homeTeam, awayTeam: b.awayTeam, gameTime: b.gameTime, leagueName: b.leagueName });
  if (!b.lineAdjusted) return key;
  const parts = key.split("|");
  parts[parts.length - 1] = fmt(b.line);
  return parts.join("|");
}

// betKeyOf always ends with the line; the exposure key is everything before it.
export const exposureKeyOf = (betKey: string): string => betKey.slice(0, betKey.lastIndexOf("|"));

const labelOf = (b: ExposureBet) => labelAtLine(b)?.trim() || b.betType;

// ---------------------------------------------------------------------------
// Sides: what the tiles' side count and Heavy on one side, and the generator's summary, count.
// ---------------------------------------------------------------------------
// TEAM: a team in one game - every market and period on it (Cubs ML, Cubs -1.5, Cubs 1H ML). TOTAL: the Over or the
// Under of one total (game / team / first inning, one period) at any line. PROP: one player's stat in one direction
// at any line - a side for the count badge only, never for Heavy on one side or the summary.
export type SideKind = "TEAM" | "TOTAL" | "PROP";
// `short`: the badge's word ("Pistons", "Over"); `name`: the summary's ("Detroit Pistons", "Over in Canucks–Capitals").
export type Side = { key: string; kind: SideKind; short: string; name: string };

const titleCase = (w: string) => (w ? w[0].toUpperCase() + w.slice(1) : w);
const dirWord = (d: string) => (d === "OVER" ? "Over" : "Under");
// The game a bet is on: its board / Odds API id. A bet without one (none today: SentParlayLeg.eventId and a board
// pick's gameId are both required) falls back to the teams and the date.
const gameOf = (b: ExposureBet) => b.eventId || [b.leagueName, b.homeTeam, b.awayTeam, b.gameTime.slice(0, 10)].join("|");

function sideOf(b: ExposureBet, cand: ParlayCandidate, desc: PickDescription | null, betKey: string): Side | null {
  if (b.betType === "PLAYER_PROP") {
    const d = describeProp(cand.pick, b.leagueName);
    if (d.status !== "OK") return null;
    const who = titleCase(d.playerWords[d.playerWords.length - 1] ?? d.player);
    const text = `${who} ${dirWord(d.direction)}`;
    return { key: exposureKeyOf(betKey), kind: "PROP", short: text, name: text };
  }
  if (!desc || desc.status !== "OK" || !desc.direction) return null;
  const game = gameOf(b);
  const short = (team: string) => shortTeamName(team, b.leagueName);
  if (desc.family === "SIDE") return { key: `${game}|TEAM|${desc.direction}`, kind: "TEAM", short: short(desc.direction), name: desc.direction };
  const word = desc.level === "FIRST_INNING" ? (desc.direction === "OVER" ? "YRFI" : "NRFI") : dirWord(desc.direction);
  const on = desc.level === "TEAM" && desc.teamTarget ? ` on ${short(desc.teamTarget)}` : "";
  const period = desc.period !== "FULL_GAME" ? `, ${periodLabel(desc.period, b.leagueName === "MLB" ? "F5" : "1H")}` : "";
  return {
    key: [game, "TOTAL", desc.period, desc.level ?? "", desc.teamTarget ?? "", desc.direction].join("|"),
    kind: "TOTAL",
    short: word,
    name: `${word}${on} in ${short(b.awayTeam)}–${short(b.homeTeam)}${period}`,
  };
}

// ---------------------------------------------------------------------------
// One bet, read once: its keys, its label, its candidate and description, its side. Cached by the bet's own fields,
// so a tile, a Swap option or a ticket's leg seen on one render is never parsed again on the next.
// ---------------------------------------------------------------------------
type Parsed = { betKey: string; key: string; label: string; cand: ParlayCandidate; desc: PickDescription | null; side: Side | null };

const betIdentity = (b: ExposureBet) => [b.eventId, b.leagueName, b.homeTeam, b.awayTeam, b.gameTime, b.betType, b.period, b.betDetail ?? "", fmt(b.line), b.lineAdjusted ? 1 : 0].join("\u0001");

// A bound, not an eviction policy: past it the cache starts over (a page holds a few hundred bets at most).
const PARSE_CACHE_MAX = 5000;
const parseCache = new Map<string, Parsed>();

function parseBet(b: ExposureBet): Parsed {
  const id = betIdentity(b);
  const hit = parseCache.get(id);
  if (hit) return hit;
  const betKey = betKeyOfBet(b);
  const cand = candidateOf(b);
  const desc = b.betType === "PLAYER_PROP" ? null : describePick(cand.pick, cand.game);
  const p: Parsed = { betKey, key: exposureKeyOf(betKey), label: labelOf(b), cand, desc, side: sideOf(b, cand, desc, betKey) };
  if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
  parseCache.set(id, p);
  return p;
}

// A bet's side (null: a market with none read, e.g. an unreadable text).
export const sideOfBet = (b: ExposureBet): Side | null => parseBet(b).side;

// Heavy on one side: this leg and another leg of the SAME parlay on one side of one game - one team in any markets
// (Cubs ML + Cubs -1.5), or one total's Over (or Under) at any lines (Over 5.5 + Over 6). Props never count.
// `siblings`: the parlay's other legs (never this one).
export function sameSideInParlay(bet: ExposureBet, siblings: readonly ExposureBet[]): boolean {
  const s = parseBet(bet).side;
  if (!s || s.kind === "PROP") return false;
  return siblings.some((o) => parseBet(o).side?.key === s.key);
}

// ---------------------------------------------------------------------------
// Opposite sides: what every final result does to the two bets - opposition.ts, the one implementation.
// ---------------------------------------------------------------------------
export { overUnderOpposition, sidesOpposition, outcomeText, type Opposition, type OppositionKind } from "@/lib/parlay/opposition";

const NONE: Opposition = { kind: "NONE", middle: null };

// Two opposite side bets (R2): each one's team and spread (an ML is 0), read at the leg's own line.
function sidePair(a: Parsed, b: Parsed): Opposition {
  const da = a.desc;
  const db = b.desc;
  if (!da || !db || da.status !== "OK" || db.status !== "OK" || !da.direction || !db.direction || da.direction === db.direction) return NONE;
  const spreadOf = (betType: string, line: number | null) => (betType === "MONEYLINE" ? 0 : line);
  const sa = spreadOf(a.cand.pick.betType, da.line);
  const sb = spreadOf(b.cand.pick.betType, db.line);
  if (sa === null || sb === null) return NONE;
  return sidesOpposition(da.direction, sa, db.direction, sb);
}

function totalsPair(a: Parsed, b: Parsed): Opposition {
  const da = a.desc;
  const db = b.desc;
  if (!da || !db || da.status !== "OK" || db.status !== "OK" || da.period !== db.period || da.level !== db.level) return NONE;
  const over = da.direction === "OVER" ? da : db;
  const under = over === da ? db : da;
  if (over.line === null || under.line === null) return NONE;
  const what = da.level === "TEAM" && da.teamTarget ? `${da.teamTarget}'s total` : "the total";
  return overUnderOpposition(over.line, under.line, what);
}

function oppositionParsed(a: Parsed, b: Parsed): Opposition | null {
  const ca = a.cand;
  const cb = b.cand;
  if (!sameGame(ca.game, cb.game)) return null;
  const aProp = ca.pick.betType === "PLAYER_PROP";
  if (aProp !== (cb.pick.betType === "PLAYER_PROP")) return null;

  if (aProp) {
    const m = contrarianMatch(ca, cb);
    // LINE_TOO_FAR is reached only after the same player, stat and opposite direction are confirmed.
    if (!m.match && m.why !== "LINE_TOO_FAR") return null;
    const da = describeProp(ca.pick, ca.game.sportName);
    const db = describeProp(cb.pick, cb.game.sportName);
    if (da.status !== "OK" || db.status !== "OK") return NONE;
    const over = da.direction === "OVER" ? da : db;
    const under = over === da ? db : da;
    if (over.line === null || under.line === null) return NONE;
    return overUnderOpposition(over.line, under.line, "the stat");
  }

  const o = classifyPair(ca, cb);
  if (o.outcome !== "RULE") return null;
  if (o.rule === "R2") return sidePair(a, b);
  if (o.rule === "R3") return totalsPair(a, b);
  if (o.rule === "R6") return { kind: "PERIODS", middle: null };
  return null;
}

// null: not opposite sides of one game (or the same ticket's legs never reach here).
export function opposition(a: ExposureBet, b: ExposureBet): Opposition | null {
  return oppositionParsed(parseBet(a), parseBet(b));
}

// Two opposing bets (opposition is not null) that are the EXACT opposite in one market: the other team's ML, the
// other side of the same spread line (-3.5 / +3.5), or the other direction of the same total line (Over / Under
// 44.5) - one period, one total. Anything else that opposes (a middle, a push-only pair, another period, a prop) is a
// partial hedge: it can still lose along with this leg.
function exactOpposite(a: Parsed, b: Parsed): boolean {
  const da = a.desc;
  const db = b.desc;
  if (!da || !db || da.status !== "OK" || db.status !== "OK" || !da.direction || !db.direction || da.direction === db.direction) return false;
  const type = a.cand.pick.betType;
  if (type !== b.cand.pick.betType || da.period !== db.period || da.level !== db.level || da.teamTarget !== db.teamTarget) return false;
  if (type === "MONEYLINE") return true;
  if (type === "SPREAD") return da.line !== null && db.line !== null && da.line === -db.line;
  return da.line === db.line;
}

// A side bet (ML / spread, any period) and a game total (Over or Under, any period, any line) on one game: the Partial
// hedge badge counts one against the other (legTags). A team total, NRFI or a prop is neither. Same-side bets
// (Cubs ML + Cubs -1.5) never reach here: both are sides.
const SIDE_TYPES: ReadonlySet<string> = new Set(["MONEYLINE", "SPREAD"]);
function sideVsGameTotal(a: Parsed, b: Parsed): boolean {
  const ta = a.cand.pick.betType;
  const tb = b.cand.pick.betType;
  const pair = (SIDE_TYPES.has(ta) && tb === "TOTAL") || (ta === "TOTAL" && SIDE_TYPES.has(tb));
  return pair && sameGame(a.cand.game, b.cand.game);
}

export const isExactOpposite =(a: ExposureBet, b: ExposureBet): boolean => opposition(a, b) !== null && exactOpposite(parseBet(a), parseBet(b));

// ---------------------------------------------------------------------------
// The exposure of a set of open tickets.
// ---------------------------------------------------------------------------
type Entry = { index: number; ticketId: string; number: number; bet: ExposureBet; betKey: string; key: string; label: string; p: Parsed };

export type KeyCount = {
  key: string;
  label: string;
  count: number;
  // Leg slots: every saved leg with this key (a ticket holding it twice counts twice). What the slot bar sizes by,
  // so the bar's slots always sum to totalLegs. Equal to `count` unless one ticket holds the key twice.
  legs: number;
  ticketIds: string[];
  ticketNumbers: number[];
  // The distinct lines it is on (null for a market with none), each with its tickets.
  lines: { line: number | null; betKey: string; label: string; ticketNumbers: number[] }[];
};

// One side across the open tickets: on how many (each ticket once, whatever markets it holds on it), and its
// earliest game (the summary's tie-break).
export type SideCount = Side & { count: number; ticketIds: string[]; ticketNumbers: number[]; firstGame: string };

export type HedgePair = {
  gameId: string;
  game: string;
  gameTime: string;
  a: { betKey: string; label: string; ticketNumbers: number[]; ticketIds: string[] };
  b: { betKey: string; label: string; ticketNumbers: number[]; ticketIds: string[] };
  kind: OppositionKind;
  middle: string | null;
};

// My Parlays' Hedges section: one entry per hedged game. In it, each of the user's bets on one side (the anchor: the
// side with fewer distinct lines) with every opposing line under it - its parlays and what the pair does (opposition.ts).
export type HedgeRow = { betKey: string; label: string; ticketNumbers: number[]; kind: OppositionKind; text: string };
export type HedgeGroup = { anchor: { betKey: string; label: string; ticketNumbers: number[] }; rows: HedgeRow[] };
export type HedgeGame = { gameId: string; game: string; gameTime: string; ticketIds: string[]; groups: HedgeGroup[] };

export type StackedGroup = KeyCount;

// Hedges are not summary lines: they have their own section (hedgeGames).
export type SummaryKind = "HEAVY" | "WATCH" | "TEAM" | "STACKED";
export const SUMMARY_KIND_LABEL: Record<SummaryKind, string> = { HEAVY: "Heavy on", WATCH: "Watch", TEAM: "Team", STACKED: "Stacked" };

// Heavy: on MORE than half of the open parlays. Watch: 40% to half. Both need 2+ parlays. A Team line (one team's ML +
// spread together) needs the Watch share too.
export const WATCH_SHARE = 0.4;
export const isHeavy = (count: number, of: number) => count >= 2 && count * 2 > of;
export const isWatch = (count: number, of: number) => count >= 2 && !isHeavy(count, of) && count >= WATCH_SHARE * of;
export type SummaryLine = { kind: SummaryKind; text: string; keys: string[]; ticketIds: string[] };

// ONE: a single key on the most tickets. TIE: 2+ keys share that count - all of them, in `ranked` order.
export type BiggestRisk =
  | { kind: "ONE"; key: string; label: string; count: number; of: number; survivors: number[] }
  | { kind: "TIE"; legs: { key: string; label: string }[]; count: number; of: number };

export type Exposure = {
  openTickets: number;
  totalLegs: number;
  uniqueLegs: number;
  biggestRisk: BiggestRisk | null;
  hedgePairs: HedgePair[];
  hedgeGames: HedgeGame[];
  stackedGroups: StackedGroup[];
  perKeyCounts: Record<string, KeyCount>;
  sideCounts: Record<string, SideCount>;
  // Every key, most tickets first (ties: the earlier game, then the label). The one order the bar, the legend,
  // biggestRisk and the summary lines read.
  ranked: KeyCount[];
  summaryLines: SummaryLine[];
  // Internals the per-leg tags read (legTags): every open leg, those legs by game id (and the rare one without an
  // id, compared with everything), and each bet's tags once worked out.
  entries: Entry[];
  byGame: Map<string, Entry[]>;
  noGameId: Entry[];
  tagCache: Map<string, LegTags>;
  openTicketIds: string[];
};

// "#2" / "#2 and #4" / "#1, #2 and #4".
export function ticketList(numbers: readonly number[]): string {
  const ns = Array.from(new Set(numbers)).sort((x, y) => x - y).map((n) => "#" + n);
  if (ns.length <= 1) return ns.join("");
  return ns.slice(0, -1).join(", ") + " and " + ns[ns.length - 1];
}

// A key's name, naming every line it is counted at: the line on the most parlays in full, then the others' lines
// ("Alabama +6 / +7"). One line (or a market with none): that line's label.
export function keyLabel(lines: readonly { line: number | null; label: string; ticketNumbers: readonly number[] }[], betType: string): string {
  const ordered = [...lines].sort((x, y) => y.ticketNumbers.length - x.ticketNumbers.length || (x.line ?? 0) - (y.line ?? 0));
  const rest = ordered.slice(1).filter((l) => l.line !== null);
  if (rest.length === 0) return ordered[0].label;
  return [ordered[0].label, ...rest.map((l) => lineText(betType, l.line!))].join(" / ");
}

// The open tickets: those ticketState (my-parlays.ts) does not call settled. A deleted ticket is simply not passed in.
export function openTicketsOf(tickets: readonly Ticket[], src: StatusSource, now: Date = new Date()): Ticket[] {
  return tickets.filter((t) => !ticketState(t, src, now).settled);
}

export const ticketLegBet = (l: Ticket["legs"][number]): ExposureBet => ({
  eventId: l.eventId,
  leagueName: l.leagueName,
  homeTeam: l.homeTeam,
  awayTeam: l.awayTeam,
  gameTime: l.gameTime,
  betType: l.betType,
  period: l.period,
  betDetail: l.betDetail,
  line: l.line,
  lineAdjusted: l.lineAdjusted,
});

// "Bears ML" / "Bears ML and Over 44.5" / "Bears ML, Over 44.5 and Lions -3".
export function labelList(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("");
  return labels.slice(0, -1).join(", ") + " and " + labels[labels.length - 1];
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// Team lines: one team's side bets on one game (full-game ML + spread, any lines - never totals or props), counted
// together by DISTINCT parlays (a parlay holding both counts once). Only when both markets are on, the combined count
// reaches the Watch share (40%, 2+ parlays) and is higher than each bet alone. A summary line only: every other count
// stays per key. Ordered by count.
function teamLines(entries: readonly Entry[], perKeyCounts: Record<string, KeyCount>, n: number): SummaryLine[] {
  type Group = { team: string; firstGame: string; keys: Set<string>; markets: Set<string>; ticketIds: Set<string> };
  const groups = new Map<string, Group>();
  for (const e of entries) {
    if ((e.bet.betType !== "MONEYLINE" && e.bet.betType !== "SPREAD") || e.bet.period !== "FULL_GAME") continue;
    const d = e.p.desc;
    if (!d || d.status !== "OK" || !d.direction) continue;
    const id = e.bet.eventId + "|" + d.direction;
    const g = groups.get(id) ?? { team: d.direction, firstGame: e.bet.gameTime, keys: new Set(), markets: new Set(), ticketIds: new Set() };
    g.keys.add(e.key);
    g.markets.add(e.bet.betType);
    g.ticketIds.add(e.ticketId);
    groups.set(id, g);
  }
  const out: { count: number; firstGame: string; line: SummaryLine }[] = [];
  for (const g of groups.values()) {
    const count = g.ticketIds.size;
    if (g.markets.size < 2 || count < 2 || count < WATCH_SHARE * n) continue;
    if (Array.from(g.keys).some((k) => perKeyCounts[k].count >= count)) continue;
    out.push({ count, firstGame: g.firstGame, line: { kind: "TEAM", text: `${g.team} (ML + spread) is on ${count} of ${plural(n, "parlay")}.`, keys: Array.from(g.keys), ticketIds: Array.from(g.ticketIds) } });
  }
  return out.sort((x, y) => y.count - x.count || (x.firstGame < y.firstGame ? -1 : x.firstGame > y.firstGame ? 1 : 0)).map((o) => o.line);
}

// The Hedges section from the pairs: per game, per connected set of opposing bets, the side with fewer distinct
// lines (then more parlays, then the label) is the anchor; each anchor lists its opposing lines, first parlay first.
function hedgeGamesOf(pairs: readonly HedgePair[]): HedgeGame[] {
  type Node = { betKey: string; label: string; ticketNumbers: number[]; ticketIds: string[]; edges: { other: string; pair: HedgePair }[] };
  const byGame = new Map<string, HedgePair[]>();
  for (const p of pairs) byGame.set(p.gameId, [...(byGame.get(p.gameId) ?? []), p]);
  const first = (n: { ticketNumbers: number[] }) => n.ticketNumbers[0] ?? 0;
  const byFirst = (x: { ticketNumbers: number[]; label: string }, y: { ticketNumbers: number[]; label: string }) => first(x) - first(y) || x.label.localeCompare(y.label);
  const games: HedgeGame[] = [];
  for (const [gameId, ps] of byGame) {
    const nodes = new Map<string, Node>();
    const node = (s: HedgePair["a"]) => {
      const n = nodes.get(s.betKey) ?? { betKey: s.betKey, label: s.label, ticketNumbers: s.ticketNumbers, ticketIds: s.ticketIds, edges: [] };
      nodes.set(s.betKey, n);
      return n;
    };
    for (const p of ps) {
      node(p.a).edges.push({ other: p.b.betKey, pair: p });
      node(p.b).edges.push({ other: p.a.betKey, pair: p });
    }
    // Two-colour each connected set (opposing bets always sit on opposite sides).
    const side = new Map<string, 0 | 1>();
    const groups: HedgeGroup[] = [];
    for (const start of nodes.values()) {
      if (side.has(start.betKey)) continue;
      const comp: Node[][] = [[], []];
      const queue: Node[] = [start];
      side.set(start.betKey, 0);
      while (queue.length > 0) {
        const n = queue.shift()!;
        comp[side.get(n.betKey)!].push(n);
        for (const e of n.edges) {
          if (side.has(e.other)) continue;
          side.set(e.other, side.get(n.betKey) === 0 ? 1 : 0);
          queue.push(nodes.get(e.other)!);
        }
      }
      const tickets = (ns: Node[]) => new Set(ns.flatMap((x) => x.ticketIds)).size;
      const label = (ns: Node[]) => ns.map((x) => x.label).sort()[0] ?? "";
      const [s0, s1] = comp;
      const anchors = s0.length !== s1.length ? (s0.length < s1.length ? s0 : s1) : tickets(s0) !== tickets(s1) ? (tickets(s0) > tickets(s1) ? s0 : s1) : label(s0) <= label(s1) ? s0 : s1;
      for (const a of [...anchors].sort(byFirst)) {
        const rows: HedgeRow[] = a.edges
          .map((e) => {
            const o = nodes.get(e.other)!;
            return { betKey: o.betKey, label: o.label, ticketNumbers: o.ticketNumbers, kind: e.pair.kind, text: outcomeText({ kind: e.pair.kind, middle: e.pair.middle }) };
          })
          .sort(byFirst);
        groups.push({ anchor: { betKey: a.betKey, label: a.label, ticketNumbers: a.ticketNumbers }, rows });
      }
    }
    groups.sort((x, y) => byFirst(x.anchor, y.anchor));
    const ticketIds = Array.from(new Set(ps.flatMap((p) => [...p.a.ticketIds, ...p.b.ticketIds])));
    games.push({ gameId, game: ps[0].game, gameTime: ps[0].gameTime, ticketIds, groups });
  }
  return games.sort((x, y) => (x.gameTime < y.gameTime ? -1 : x.gameTime > y.gameTime ? 1 : x.game.localeCompare(y.game)));
}

// Every open leg that could be on `eventId`'s game: that game's legs, and any leg without a game id. (No id: every leg.)
function* legsOnGame(e: Pick<Exposure, "entries" | "byGame" | "noGameId">, eventId: string): Iterable<Entry> {
  if (!eventId) {
    yield* e.entries;
    return;
  }
  yield* e.byGame.get(eventId) ?? [];
  yield* e.noGameId;
}

export function computeExposure(openTickets: readonly Ticket[]): Exposure {
  const entries: Entry[] = [];
  const byGame = new Map<string, Entry[]>();
  const noGameId: Entry[] = [];
  for (const t of openTickets) {
    for (const l of t.legs) {
      const bet = ticketLegBet(l);
      const p = parseBet(bet);
      const e: Entry = { index: entries.length, ticketId: t.id, number: t.number, bet, betKey: p.betKey, key: p.key, label: p.label, p };
      entries.push(e);
      if (bet.eventId) byGame.set(bet.eventId, [...(byGame.get(bet.eventId) ?? []), e]);
      else noGameId.push(e);
    }
  }

  // Per exposure key: the tickets it is on (once per ticket), and each line's own tickets.
  const perKeyCounts: Record<string, KeyCount> = {};
  const keyTickets = new Map<string, Set<string>>();
  const keyBetType = new Map<string, string>();
  const repBet = new Map<string, ExposureBet>();
  for (const e of entries) {
    const k = (perKeyCounts[e.key] ??= { key: e.key, label: e.label, count: 0, legs: 0, ticketIds: [], ticketNumbers: [], lines: [] });
    if (!keyBetType.has(e.key)) keyBetType.set(e.key, e.bet.betType);
    if (!repBet.has(e.betKey)) repBet.set(e.betKey, e.bet);
    k.legs++;
    const seen = keyTickets.get(e.key) ?? new Set<string>();
    keyTickets.set(e.key, seen);
    if (!seen.has(e.ticketId)) {
      seen.add(e.ticketId);
      k.ticketIds.push(e.ticketId);
      k.ticketNumbers.push(e.number);
      k.count++;
    }
    const line = k.lines.find((x) => x.betKey === e.betKey);
    if (line) {
      if (!line.ticketNumbers.includes(e.number)) line.ticketNumbers.push(e.number);
    } else k.lines.push({ line: e.bet.line, betKey: e.betKey, label: e.label, ticketNumbers: [e.number] });
  }
  for (const k of Object.values(perKeyCounts)) {
    k.ticketNumbers.sort((x, y) => x - y);
    for (const l of k.lines) l.ticketNumbers.sort((x, y) => x - y);
    // The label names every line it counts, the line on the most parlays first.
    k.label = keyLabel(k.lines, keyBetType.get(k.key)!);
  }

  // Per side: the tickets holding any bet on it (once per ticket).
  const sideCounts: Record<string, SideCount> = {};
  for (const e of entries) {
    const s = e.p.side;
    if (!s) continue;
    const c = (sideCounts[s.key] ??= { ...s, count: 0, ticketIds: [], ticketNumbers: [], firstGame: e.bet.gameTime });
    if (e.bet.gameTime < c.firstGame) c.firstGame = e.bet.gameTime;
    if (c.ticketIds.includes(e.ticketId)) continue;
    c.ticketIds.push(e.ticketId);
    c.ticketNumbers.push(e.number);
    c.count++;
  }
  for (const c of Object.values(sideCounts)) c.ticketNumbers.sort((x, y) => x - y);

  // Stacked: one key at 2+ lines. Lines ordered easiest to win first (duplicateLine).
  const stackedGroups: StackedGroup[] = [];
  for (const k of Object.values(perKeyCounts)) {
    if (k.lines.length < 2) continue;
    const lines = [...k.lines].sort((x, y) => {
      const d = duplicateLine(parseBet(repBet.get(x.betKey)!).cand, parseBet(repBet.get(y.betKey)!).cand);
      return d?.better === "A" ? -1 : d?.better === "B" ? 1 : 0;
    });
    stackedGroups.push({ ...k, lines });
  }

  // Hedges: opposite sides on two DIFFERENT open tickets, one pair per two exact bets. Only legs that can share a game
  // are compared: within each game's legs, and a leg without a game id against every other leg.
  const pairs = new Map<string, HedgePair>();
  const visit = (x: Entry, y: Entry) => {
    if (x.ticketId === y.ticketId || x.betKey === y.betKey) return;
    const o = oppositionParsed(x.p, y.p);
    if (!o) return;
    const [p, q] = x.betKey < y.betKey ? [x, y] : [y, x];
    const id = p.betKey + "\u0000" + q.betKey;
    const pair = pairs.get(id) ?? {
      gameId: p.bet.eventId,
      game: `${p.bet.awayTeam} @ ${p.bet.homeTeam}`,
      gameTime: p.bet.gameTime,
      a: { betKey: p.betKey, label: p.label, ticketNumbers: [], ticketIds: [] },
      b: { betKey: q.betKey, label: q.label, ticketNumbers: [], ticketIds: [] },
      kind: o.kind,
      middle: o.middle,
    };
    for (const [side, e] of [[pair.a, p], [pair.b, q]] as const) {
      if (!side.ticketIds.includes(e.ticketId)) {
        side.ticketIds.push(e.ticketId);
        side.ticketNumbers.push(e.number);
      }
    }
    pairs.set(id, pair);
  };
  for (const legs of byGame.values()) for (let i = 0; i < legs.length; i++) for (let j = i + 1; j < legs.length; j++) visit(legs[i], legs[j]);
  for (const x of noGameId) for (const y of entries) if (y !== x && (y.bet.eventId || y.index > x.index)) visit(x, y);
  const hedgePairs = Array.from(pairs.values());
  for (const h of hedgePairs) for (const s of [h.a, h.b]) s.ticketNumbers.sort((x, y) => x - y);
  const hedgeGames = hedgeGamesOf(hedgePairs);

  // The one order: most tickets first (ties: the earlier game, then the label).
  const n = openTickets.length;
  const firstGame = new Map<string, string>();
  for (const e of entries) {
    const g = firstGame.get(e.key);
    if (g === undefined || e.bet.gameTime < g) firstGame.set(e.key, e.bet.gameTime);
  }
  const ranked = Object.values(perKeyCounts).sort((x, y) => {
    if (y.count !== x.count) return y.count - x.count;
    const gx = firstGame.get(x.key)!;
    const gy = firstGame.get(y.key)!;
    return gx !== gy ? (gx < gy ? -1 : 1) : x.label.localeCompare(y.label);
  });
  const survivorsOf = (k: KeyCount) => openTickets.filter((t) => !k.ticketIds.includes(t.id)).map((t) => t.number).sort((x, y) => x - y);

  // Most riding on: the key on the most tickets, or every key tied on that count - never one picked from a tie.
  const top = ranked[0];
  const tied = top ? ranked.filter((k) => k.count === top.count) : [];
  const biggestRisk: BiggestRisk | null = !top
    ? null
    : tied.length >= 2
      ? { kind: "TIE", legs: tied.map((k) => ({ key: k.key, label: k.label })), count: top.count, of: n }
      : { kind: "ONE", key: top.key, label: top.label, count: top.count, of: n, survivors: survivorsOf(top) };
  const wouldLose = (count: number) => (count === n ? `all ${plural(n, "parlay")} would lose` : `${count} of ${plural(n, "parlay")} would lose`);
  const qualifies = (count: number) => isHeavy(count, n) || isWatch(count, n);
  // A tie that qualifies gets one summary line naming every tied leg (in its kind's place, by count).
  const tiedKeys = new Set(biggestRisk?.kind === "TIE" && qualifies(biggestRisk.count) ? tied.map((k) => k.key) : []);

  // Heavy then Watch, each by count (ranked); then Team, Hedged, Stacked.
  type Counted = { count: number; line: SummaryLine };
  const counted: Counted[] = [];
  if (tiedKeys.size > 0) {
    const text = `${labelList(tied.map((k) => k.label))} are each on ${top.count} of ${plural(n, "parlay")} — if any one misses, ${wouldLose(top.count)}.`;
    const ticketIds = Array.from(new Set(tied.flatMap((k) => k.ticketIds)));
    counted.push({ count: top.count, line: { kind: isHeavy(top.count, n) ? "HEAVY" : "WATCH", text, keys: tied.map((k) => k.key), ticketIds } });
  }
  for (const k of ranked) {
    if (tiedKeys.has(k.key) || !qualifies(k.count)) continue;
    const text = `${k.label} is on ${k.count} of ${plural(n, "parlay")} — if it misses, ${wouldLose(k.count)}.`;
    counted.push({ count: k.count, line: { kind: isHeavy(k.count, n) ? "HEAVY" : "WATCH", text, keys: [k.key], ticketIds: [...k.ticketIds] } });
  }
  const order = (kind: SummaryKind) => (kind === "HEAVY" ? 0 : 1);
  const summaryLines: SummaryLine[] = counted.sort((x, y) => order(x.line.kind) - order(y.line.kind) || y.count - x.count).map((c) => c.line);
  summaryLines.push(...teamLines(entries, perKeyCounts, n));
  for (const g of stackedGroups) {
    const at = g.lines.map((l) => `${l.label} (${ticketList(l.ticketNumbers)})`).join(", ");
    summaryLines.push({ kind: "STACKED", text: `Same bet at ${g.lines.length} lines: ${at}.`, keys: [g.key], ticketIds: [...g.ticketIds] });
  }

  return {
    openTickets: n,
    totalLegs: entries.length,
    uniqueLegs: Object.keys(perKeyCounts).length,
    biggestRisk,
    hedgePairs,
    hedgeGames,
    stackedGroups,
    perKeyCounts,
    sideCounts,
    ranked,
    summaryLines,
    entries,
    byGame,
    noGameId,
    tagCache: new Map(),
    openTicketIds: openTickets.map((t) => t.id),
  };
}

// ---------------------------------------------------------------------------
// One leg's tags against the open tickets: a generated leg, a Swap candidate, a Hybrid leg, or a ticket's own leg.
// Every count is of the user's OTHER open parlays (never `ownTicketId`), each parlay once.
// ---------------------------------------------------------------------------
export type LegTags = {
  // Open tickets holding this exposure key (any line).
  count: number;
  ticketNumbers: number[];
  // N: the user's other open parlays (all of them, or all but `ownTicketId`).
  others: number;
  // This leg's side and the other parlays with any bet on it, in any market. null: no side read.
  side: (Side & { count: number; ticketNumbers: number[] }) | null;
  // Other parlays holding the exact opposite (exactOpposite), and those holding only some other opposing bet on this
  // game (a middle, a push-only pair, another period, a prop), or a game total against this side leg (a side against
  // this total leg). A parlay with both counts as hedged only.
  hedgedOn: number;
  hedgeTicketIds: string[];
  partialOn: number;
  partialTicketIds: string[];
  // Every opposition kind met on this game (opposition.ts), from the same pass.
  oppositionKinds: OppositionKind[];
  // The game's id in My Parlays' Hedges section (hedgeGames), when anything opposes.
  hedgeGameId: string | null;
  // On no open ticket.
  isNew: boolean;
};

export function legTags(exposure: Exposure, bet: ExposureBet, ownTicketId?: string): LegTags {
  const cacheKey = betIdentity(bet) + "\u0002" + (ownTicketId ?? "");
  const hit = exposure.tagCache.get(cacheKey);
  if (hit) return hit;

  const p = parseBet(bet);
  const k = exposure.perKeyCounts[p.key];
  const own = ownTicketId !== undefined && exposure.openTicketIds.includes(ownTicketId) ? ownTicketId : null;
  const others = exposure.openTickets - (own ? 1 : 0);

  let side: LegTags["side"] = null;
  if (p.side) {
    const c = exposure.sideCounts[p.side.key];
    const keep = c ? c.ticketIds.map((id, i) => [id, c.ticketNumbers[i]] as const).filter(([id]) => id !== own) : [];
    side = { ...p.side, count: keep.length, ticketNumbers: keep.map(([, num]) => num).sort((x, y) => x - y) };
  }

  const hedged = new Set<string>();
  const partial = new Set<string>();
  const kinds = new Set<OppositionKind>();
  let hedgeGameId: string | null = null;
  for (const e of legsOnGame(exposure, bet.eventId)) {
    if (e.ticketId === own || hedged.has(e.ticketId)) continue;
    const o = oppositionParsed(p, e.p);
    if (!o) {
      // A side (ML / spread) against a game total on the same game, either way round: a partial hedge only. Not an
      // opposition (no kind, no Hedges entry): the badge's tap lights those parlays instead.
      if (sideVsGameTotal(p, e.p)) {
        hedgeGameId ??= e.bet.eventId;
        partial.add(e.ticketId);
      }
      continue;
    }
    kinds.add(o.kind);
    hedgeGameId ??= e.bet.eventId;
    if (exactOpposite(p, e.p)) {
      hedged.add(e.ticketId);
      partial.delete(e.ticketId);
    } else partial.add(e.ticketId);
  }

  const tags: LegTags = {
    count: k?.count ?? 0,
    ticketNumbers: k ? [...k.ticketNumbers] : [],
    others,
    side,
    hedgedOn: hedged.size,
    hedgeTicketIds: Array.from(hedged),
    partialOn: partial.size,
    partialTicketIds: Array.from(partial),
    oppositionKinds: Array.from(kinds),
    hedgeGameId,
    isNew: !k,
  };
  exposure.tagCache.set(cacheKey, tags);
  return tags;
}
