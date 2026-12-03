// My Parlays' exposure engine: how the user's OPEN tickets overlap. Pure, client-safe, no DB reads. Information only:
// nothing in the generator, Hedge / Contrarian / Swap or Hybrid reads this to choose or order legs.
//
// Counted by tickets, never dollars. Every relationship comes from the existing classifiers, never re-derived here:
//   - exposure key = betKeyOf (selection.ts) without its line: the same game, period, market, side / direction, team
//     target, and player + stat for a prop. The same bet at two lines is one exposure key.
//   - Stacked: one exposure key at 2+ different lines across open tickets.
//   - Hedge: opposite sides of one game on two different open tickets - classifyPair R2 (side vs side, incl. an ML
//     against the other team's spread), R3 (over vs under of one total) and R6 (opposite directions across periods);
//     props through contrarianMatch (the same player and stat, the other direction; any line gap).
//     Every possible final margin / total is graded for both legs (a whole line landed on is a push), and the pair
//     reads as a middle (both win), both lose, a push (the only overlap) or "they can't both win" (opposition).
//   - One counting rule: every count here - most riding on, the slot bar and its legend, the ×N tags, the summary
//     lines - is perKeyCounts, keyed by that line-agnostic exposure key, and every ordering is `ranked`. A key's name
//     lists every line it counts ("Alabama +6 / +7"); a leg sent at another line is named at the sent line.
//   - Most riding on (biggestRisk): the key on the most tickets, or a TIE (every key sharing that count) - never one
//     picked from a tie.
//   - summaryLines: rule-written sentences (no AI): Heavy on (more than half the open parlays) and Watch (40% to
//     half), by count; Team (one team's ML + spread together, a summary only); Hedged; Stacked.
//   - "Eligible picks unused" is not here: the server works it out (server/data/my-parlays-eligible.ts).
import { betKeyOf } from "@/lib/parlay/selection";
import { classifyPair, describePick, describeProp, sameGame, type ParlayCandidate } from "@/lib/parlay/relationship-classifier";
import { contrarianMatch } from "@/lib/parlay/contrarian-match";
import { duplicateLine } from "@/lib/parlay/same-game-rules";
import { ticketState, type StatusSource, type Ticket } from "@/lib/parlay/my-parlays";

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

// ---------------------------------------------------------------------------
// Opposite sides: what every final result does to the two bets.
//
// Results are whole numbers, and landing exactly on a whole line is a PUSH, never a win. So each possible final
// margin (two side bets) or final total (an over and an under) is graded for both bets - win, push or lose - and the
// pair is reported as:
//   MIDDLE     results where BOTH win            "middle if Miami Hurricanes wins by 6" / "... by 8–9"
//   BOTH_LOSE  results where BOTH lose           "both lose if Miami Hurricanes wins by 1–5"
//   PUSH       only a push overlaps (no result wins or loses both)   "push on Miami Hurricanes by 6"
//   NONE       every result: one wins, the other loses               (no note: "they can't both win")
//   PERIODS    opposite sides in different periods (R6): not on one scale, no note
// For two opposite bets only one of MIDDLE / BOTH_LOSE can exist. A margin of 0 (a tie) is left out: no league
// here ends level.
// ---------------------------------------------------------------------------
export type OppositionKind = "MIDDLE" | "BOTH_LOSE" | "PUSH" | "NONE" | "PERIODS";
// `middle`: the note shown with the pair (null for NONE / PERIODS) - named for what it usually is.
export type Opposition = { kind: OppositionKind; middle: string | null };

type Grade = "W" | "P" | "L";
const gradeAt = (score: number): Grade => (score > 0 ? "W" : score === 0 ? "P" : "L");
const range = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);

// Contiguous runs of a sorted list of integers.
function runs(values: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const v of values) {
    const last = out[out.length - 1];
    if (last && v === last[1] + 1) last[1] = v;
    else out.push([v, v]);
  }
  return out;
}

// What happens at each result: `results` are the possible finals, `grade` grades both bets at one of them.
function classifyResults(results: number[], grade: (r: number) => [Grade, Grade]): { both: number[]; lose: number[]; push: number[] } {
  const both: number[] = [];
  const lose: number[] = [];
  const push: number[] = [];
  for (const r of results) {
    const [x, y] = grade(r);
    if (x === "W" && y === "W") both.push(r);
    else if (x === "L" && y === "L") lose.push(r);
    else if (x === "P" || y === "P") push.push(r);
  }
  return { both, lose, push };
}

// Two side bets (ML / spread) on opposite teams. Each is (team, spread): an ML is a spread of 0. m = team A's final
// margin; A's bet scores m + a, B's scores -m + b.
export function sidesOpposition(teamA: string, a: number, teamB: string, b: number): Opposition {
  const reach = Math.ceil(Math.max(Math.abs(a), Math.abs(b))) + 2;
  const margins: number[] = [];
  for (let m = -reach; m <= reach; m++) if (m !== 0) margins.push(m);
  const c = classifyResults(margins, (m) => [gradeAt(m + a), gradeAt(-m + b)]);
  // "Team A wins by 1–3 or Team B wins by 2": A's wins are m > 0, B's are m < 0.
  const byTeam = (ms: number[], verb: string) => {
    const parts: string[] = [];
    for (const [from, to] of runs(ms.filter((m) => m < 0).map((m) => -m).sort((x, y) => x - y))) parts.push(`${teamB}${verb} by ${range(from, to)}`);
    for (const [from, to] of runs(ms.filter((m) => m > 0).sort((x, y) => x - y))) parts.push(`${teamA}${verb} by ${range(from, to)}`);
    return parts.join(" or ");
  };
  if (c.both.length > 0) return { kind: "MIDDLE", middle: `middle if ${byTeam(c.both, " wins")}` };
  if (c.lose.length > 0) return { kind: "BOTH_LOSE", middle: `both lose if ${byTeam(c.lose, " wins")}` };
  if (c.push.length > 0) return { kind: "PUSH", middle: `push on ${byTeam(c.push, "")}` };
  return { kind: "NONE", middle: null };
}

// An over at `over` and an under at `under` of one number (`what`: "the total", "the stat").
export function overUnderOpposition(over: number, under: number, what: string): Opposition {
  const lo = Math.floor(Math.min(over, under)) - 2;
  const hi = Math.ceil(Math.max(over, under)) + 2;
  const totals: number[] = [];
  for (let t = Math.max(0, lo); t <= hi; t++) totals.push(t);
  const c = classifyResults(totals, (t) => [gradeAt(t - over), gradeAt(under - t)]);
  const lands = (ts: number[]) => runs(ts).map(([from, to]) => range(from, to)).join(" or ");
  if (c.both.length > 0) return { kind: "MIDDLE", middle: `middle if ${what} lands ${lands(c.both)}` };
  if (c.lose.length > 0) return { kind: "BOTH_LOSE", middle: `both lose if ${what} lands ${lands(c.lose)}` };
  if (c.push.length > 0) return { kind: "PUSH", middle: `push if ${what} lands ${lands(c.push)}` };
  return { kind: "NONE", middle: null };
}

const NONE: Opposition = { kind: "NONE", middle: null };

// Two opposite side bets (R2): each one's team and spread (an ML is 0), read at the leg's own line.
function sidePair(a: ParlayCandidate, b: ParlayCandidate): Opposition {
  const da = describePick(a.pick, a.game);
  const db = describePick(b.pick, b.game);
  if (da.status !== "OK" || db.status !== "OK" || !da.direction || !db.direction || da.direction === db.direction) return NONE;
  const spreadOf = (betType: string, line: number | null) => (betType === "MONEYLINE" ? 0 : line);
  const sa = spreadOf(a.pick.betType, da.line);
  const sb = spreadOf(b.pick.betType, db.line);
  if (sa === null || sb === null) return NONE;
  return sidesOpposition(da.direction, sa, db.direction, sb);
}

function totalsPair(a: ParlayCandidate, b: ParlayCandidate): Opposition {
  const da = describePick(a.pick, a.game);
  const db = describePick(b.pick, b.game);
  if (da.status !== "OK" || db.status !== "OK" || da.period !== db.period || da.level !== db.level) return NONE;
  const over = da.direction === "OVER" ? da : db;
  const under = over === da ? db : da;
  if (over.line === null || under.line === null) return NONE;
  const what = da.level === "TEAM" && da.teamTarget ? `${da.teamTarget}'s total` : "the total";
  return overUnderOpposition(over.line, under.line, what);
}

// null: not opposite sides of one game (or the same ticket's legs never reach here).
export function opposition(a: ExposureBet, b: ExposureBet): Opposition | null {
  const ca = candidateOf(a);
  const cb = candidateOf(b);
  if (!sameGame(ca.game, cb.game)) return null;
  const aProp = a.betType === "PLAYER_PROP";
  if (aProp !== (b.betType === "PLAYER_PROP")) return null;

  if (aProp) {
    const m = contrarianMatch(ca, cb);
    // LINE_TOO_FAR is reached only after the same player, stat and opposite direction are confirmed.
    if (!m.match && m.why !== "LINE_TOO_FAR") return null;
    const da = describeProp(ca.pick, a.leagueName);
    const db = describeProp(cb.pick, b.leagueName);
    if (da.status !== "OK" || db.status !== "OK") return NONE;
    const over = da.direction === "OVER" ? da : db;
    const under = over === da ? db : da;
    if (over.line === null || under.line === null) return NONE;
    return overUnderOpposition(over.line, under.line, "the stat");
  }

  const o = classifyPair(ca, cb);
  if (o.outcome !== "RULE") return null;
  if (o.rule === "R2") return sidePair(ca, cb);
  if (o.rule === "R3") return totalsPair(ca, cb);
  if (o.rule === "R6") return { kind: "PERIODS", middle: null };
  return null;
}

// ---------------------------------------------------------------------------
// The exposure of a set of open tickets.
// ---------------------------------------------------------------------------
type Entry = { ticketId: string; number: number; bet: ExposureBet; betKey: string; key: string; label: string };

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

export type HedgePair = {
  a: { betKey: string; label: string; ticketNumbers: number[]; ticketIds: string[] };
  b: { betKey: string; label: string; ticketNumbers: number[]; ticketIds: string[] };
  kind: OppositionKind;
  middle: string | null;
};

export type StackedGroup = KeyCount;

export type SummaryKind = "HEAVY" | "WATCH" | "TEAM" | "HEDGED" | "STACKED";
export const SUMMARY_KIND_LABEL: Record<SummaryKind, string> = { HEAVY: "Heavy on", WATCH: "Watch", TEAM: "Team", HEDGED: "Hedged", STACKED: "Stacked" };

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
  stackedGroups: StackedGroup[];
  perKeyCounts: Record<string, KeyCount>;
  // Every key, most tickets first (ties: the earlier game, then the label). The one order the bar, the legend,
  // biggestRisk and the summary lines read.
  ranked: KeyCount[];
  summaryLines: SummaryLine[];
  // Internals the per-leg tags read (legTags).
  entries: Entry[];
  openTicketIds: string[];
};

// "#2" / "#2 and #4" / "#1, #2 and #4".
export function ticketList(numbers: readonly number[]): string {
  const ns = Array.from(new Set(numbers)).sort((x, y) => x - y).map((n) => "#" + n);
  if (ns.length <= 1) return ns.join("");
  return ns.slice(0, -1).join(", ") + " and " + ns[ns.length - 1];
}

const labelOf = (b: ExposureBet) => labelAtLine(b)?.trim() || b.betType;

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
    const c = candidateOf(e.bet);
    const d = describePick(c.pick, c.game);
    if (d.status !== "OK" || !d.direction) continue;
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

export function computeExposure(openTickets: readonly Ticket[]): Exposure {
  const entries: Entry[] = [];
  for (const t of openTickets) {
    for (const l of t.legs) {
      const bet = ticketLegBet(l);
      const betKey = betKeyOfBet(bet);
      entries.push({ ticketId: t.id, number: t.number, bet, betKey, key: exposureKeyOf(betKey), label: labelOf(bet) });
    }
  }

  // Per exposure key: the tickets it is on (once per ticket), and each line's own tickets.
  const perKeyCounts: Record<string, KeyCount> = {};
  for (const e of entries) {
    const k = (perKeyCounts[e.key] ??= { key: e.key, label: e.label, count: 0, legs: 0, ticketIds: [], ticketNumbers: [], lines: [] });
    k.legs++;
    if (!k.ticketIds.includes(e.ticketId)) {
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
    k.label = keyLabel(k.lines, entries.find((e) => e.key === k.key)!.bet.betType);
  }

  // Stacked: one key at 2+ lines. Lines ordered easiest to win first (duplicateLine).
  const stackedGroups: StackedGroup[] = [];
  for (const k of Object.values(perKeyCounts)) {
    if (k.lines.length < 2) continue;
    const rep = (betKey: string) => entries.find((e) => e.betKey === betKey)!.bet;
    const lines = [...k.lines].sort((x, y) => {
      const d = duplicateLine(candidateOf(rep(x.betKey)), candidateOf(rep(y.betKey)));
      return d?.better === "A" ? -1 : d?.better === "B" ? 1 : 0;
    });
    stackedGroups.push({ ...k, lines });
  }

  // Hedges: opposite sides on two DIFFERENT open tickets, one pair per two exact bets.
  const pairs = new Map<string, HedgePair>();
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const x = entries[i];
      const y = entries[j];
      if (x.ticketId === y.ticketId || x.betKey === y.betKey) continue;
      const o = opposition(x.bet, y.bet);
      if (!o) continue;
      const [p, q] = x.betKey < y.betKey ? [x, y] : [y, x];
      const id = p.betKey + "\u0000" + q.betKey;
      const pair = pairs.get(id) ?? { a: { betKey: p.betKey, label: p.label, ticketNumbers: [], ticketIds: [] }, b: { betKey: q.betKey, label: q.label, ticketNumbers: [], ticketIds: [] }, kind: o.kind, middle: o.middle };
      for (const [side, e] of [[pair.a, p], [pair.b, q]] as const) {
        if (!side.ticketIds.includes(e.ticketId)) {
          side.ticketIds.push(e.ticketId);
          side.ticketNumbers.push(e.number);
        }
      }
      pairs.set(id, pair);
    }
  }
  const hedgePairs = Array.from(pairs.values());
  for (const h of hedgePairs) for (const s of [h.a, h.b]) s.ticketNumbers.sort((x, y) => x - y);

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
  for (const h of hedgePairs) {
    const both = `${h.a.label} (${ticketList(h.a.ticketNumbers)}) and ${h.b.label} (${ticketList(h.b.ticketNumbers)})`;
    const text =
      h.kind === "MIDDLE" || h.kind === "BOTH_LOSE"
        ? `${both} are opposite sides — ${h.middle}.`
        : h.kind === "PUSH"
          ? `${both} are opposite sides — ${h.middle}, otherwise one side loses.`
          : h.kind === "PERIODS"
            ? `${both} are opposite sides in different periods.`
            : `${both} are opposite sides — they can't both win.`;
    summaryLines.push({ kind: "HEDGED", text, keys: [exposureKeyOf(h.a.betKey), exposureKeyOf(h.b.betKey)], ticketIds: [...h.a.ticketIds, ...h.b.ticketIds] });
  }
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
    stackedGroups,
    perKeyCounts,
    ranked,
    summaryLines,
    entries,
    openTicketIds: openTickets.map((t) => t.id),
  };
}

// ---------------------------------------------------------------------------
// One leg's tags against the open tickets: a generated leg, a Swap candidate, a Hybrid leg, or a ticket's own leg.
// ---------------------------------------------------------------------------
export type LegTags = {
  // Open tickets holding this exposure key (any line).
  count: number;
  ticketNumbers: number[];
  // Opposite sides on open tickets (another ticket than `ownTicketId`).
  hedges: { number: number; label: string; middle: string | null }[];
  // The same exposure key is on an open ticket at another line.
  stacked: boolean;
  // On no open ticket.
  isNew: boolean;
};

export function legTags(exposure: Exposure, bet: ExposureBet, ownTicketId?: string): LegTags {
  const betKey = betKeyOfBet(bet);
  const k = exposure.perKeyCounts[exposureKeyOf(betKey)];
  const hedges: LegTags["hedges"] = [];
  const seen = new Set<string>();
  for (const e of exposure.entries) {
    if (e.ticketId === ownTicketId) continue;
    const o = opposition(bet, e.bet);
    if (!o) continue;
    const id = e.number + "|" + e.betKey;
    if (seen.has(id)) continue;
    seen.add(id);
    hedges.push({ number: e.number, label: e.label, middle: o.middle });
  }
  hedges.sort((x, y) => x.number - y.number);
  const stacked = !!k && k.lines.some((l) => l.betKey !== betKey);
  return { count: k?.count ?? 0, ticketNumbers: k ? [...k.ticketNumbers] : [], hedges, stacked, isNew: !k };
}
