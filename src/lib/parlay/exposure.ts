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
//     A middle - a result where both legs win - is named when there is one: bothWinWindow (swap-classify.ts) for an
//     ML against the other team's spread, and the same margin arithmetic for two opposite spreads, an over and an
//     under of one total, and a prop's over and under. Otherwise a plain hedge.
//   - One counting rule: every count here - most riding on, the slot bar and its legend, the ×N tags, the summary
//     lines - is perKeyCounts, keyed by that line-agnostic exposure key, and every ordering is `ranked`.
//   - Most riding on (biggestRisk): the key on the most tickets, or a TIE (every key sharing that count) - never one
//     picked from a tie.
//   - summaryLines: rule-written sentences (no AI), kinds Heavy on / Hedged / Stacked / Watch.
//   - "Eligible picks unused" is not here: the server works it out (server/data/my-parlays-eligible.ts).
import { betKeyOf } from "@/lib/parlay/selection";
import { classifyPair, describePick, describeProp, sameGame, type ParlayCandidate } from "@/lib/parlay/relationship-classifier";
import { contrarianMatch } from "@/lib/parlay/contrarian-match";
import { duplicateLine } from "@/lib/parlay/same-game-rules";
import { bothWinWindow } from "@/lib/parlay/swap-classify";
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
// Opposite sides and middles.
// ---------------------------------------------------------------------------
export type Opposition = { middle: string | null };

const range = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);
// The whole numbers strictly between lo and hi.
function strictlyBetween(lo: number, hi: number): [number, number] | null {
  const from = Math.floor(lo) + 1;
  const to = Math.ceil(hi) - 1;
  return from <= to ? [from, to] : null;
}

// Two opposite spreads: team X at a, team Y at b. X covers when margin m (X - Y) > -a, Y when m < b.
function spreadsMiddle(a: ParlayCandidate, b: ParlayCandidate): string | null {
  if (a.pick.period !== b.pick.period) return null;
  const da = describePick(a.pick, a.game);
  const db = describePick(b.pick, b.game);
  if (da.status !== "OK" || db.status !== "OK" || da.line === null || db.line === null || !da.direction || !db.direction) return null;
  const w = strictlyBetween(-da.line, db.line);
  if (!w) return null;
  const [from, to] = w;
  if (from >= 1) return `middle if ${da.direction} win by ${range(from, to)}`;
  if (to <= -1) return `middle if ${db.direction} win by ${range(-to, -from)}`;
  return `middle if the margin lands between ${db.direction} by ${-from} and ${da.direction} by ${to}`;
}

// An over at `over` and an under at `under` of the same number: both win strictly between them.
function overUnderMiddle(over: number | null, under: number | null, what: string): string | null {
  if (over === null || under === null) return null;
  const w = strictlyBetween(over, under);
  return w ? `middle if ${what} lands ${range(w[0], w[1])}` : null;
}

function totalsMiddle(a: ParlayCandidate, b: ParlayCandidate): string | null {
  const da = describePick(a.pick, a.game);
  const db = describePick(b.pick, b.game);
  if (da.status !== "OK" || db.status !== "OK" || da.period !== db.period || da.level !== db.level) return null;
  const over = da.direction === "OVER" ? da : db;
  const under = over === da ? db : da;
  const what = da.level === "TEAM" && da.teamTarget ? `${da.teamTarget}'s total` : "the total";
  return overUnderMiddle(over.line, under.line, what);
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
    if (da.status !== "OK" || db.status !== "OK") return { middle: null };
    const over = da.direction === "OVER" ? da : db;
    const under = over === da ? db : da;
    return { middle: overUnderMiddle(over.line, under.line, "the stat") };
  }

  const o = classifyPair(ca, cb);
  if (o.outcome !== "RULE") return null;
  if (o.rule === "R2") {
    const w = bothWinWindow(ca, cb);
    if (w) return { middle: `middle if ${w.team} win by ${range(w.from, w.to)}` };
    return { middle: a.betType === "SPREAD" && b.betType === "SPREAD" ? spreadsMiddle(ca, cb) : null };
  }
  if (o.rule === "R3") return { middle: totalsMiddle(ca, cb) };
  if (o.rule === "R6") return { middle: null };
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
  middle: string | null;
};

export type StackedGroup = KeyCount;

export type SummaryKind = "HEAVY" | "HEDGED" | "STACKED" | "WATCH";
export const SUMMARY_KIND_LABEL: Record<SummaryKind, string> = { HEAVY: "Heavy on", HEDGED: "Hedged", STACKED: "Stacked", WATCH: "Watch" };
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

const labelOf = (b: ExposureBet) => (b.betDetail && b.betDetail.trim()) || b.betType;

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
    // The label: the line on the most tickets.
    k.label = [...k.lines].sort((x, y) => y.ticketNumbers.length - x.ticketNumbers.length)[0].label;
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
      const pair = pairs.get(id) ?? { a: { betKey: p.betKey, label: p.label, ticketNumbers: [], ticketIds: [] }, b: { betKey: q.betKey, label: q.label, ticketNumbers: [], ticketIds: [] }, middle: o.middle };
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
  // A tie on 2+ parlays gets one summary line naming every tied leg.
  const tiedKeys = new Set(biggestRisk?.kind === "TIE" && biggestRisk.count >= 2 ? tied.map((k) => k.key) : []);
  const heavy = (count: number) => count >= 2 && count * 2 > n;
  const wouldLose = (count: number) => (count === n ? `all ${plural(n, "parlay")} would lose` : `${count} of ${plural(n, "parlay")} would lose`);

  // Sentences.
  const summaryLines: SummaryLine[] = [];
  if (tiedKeys.size > 0) {
    const text = `${labelList(tied.map((k) => k.label))} are each on ${top.count} of ${plural(n, "parlay")} — if any one misses, ${wouldLose(top.count)}.`;
    const ticketIds = Array.from(new Set(tied.flatMap((k) => k.ticketIds)));
    summaryLines.push({ kind: heavy(top.count) ? "HEAVY" : "WATCH", text, keys: tied.map((k) => k.key), ticketIds });
  }
  for (const k of ranked) {
    if (tiedKeys.has(k.key) || !heavy(k.count)) continue;
    summaryLines.push({ kind: "HEAVY", text: `${k.label} is on ${k.count} of ${plural(n, "parlay")} — if it misses, ${wouldLose(k.count)}.`, keys: [k.key], ticketIds: [...k.ticketIds] });
  }
  for (const h of hedgePairs) {
    const both = `${h.a.label} (${ticketList(h.a.ticketNumbers)}) and ${h.b.label} (${ticketList(h.b.ticketNumbers)})`;
    const text = h.middle ? `${both} are opposite sides — ${h.middle}, otherwise one side loses.` : `${both} are opposite sides — one of them loses.`;
    summaryLines.push({ kind: "HEDGED", text, keys: [exposureKeyOf(h.a.betKey), exposureKeyOf(h.b.betKey)], ticketIds: [...h.a.ticketIds, ...h.b.ticketIds] });
  }
  for (const g of stackedGroups) {
    const at = g.lines.map((l) => `${l.label} (${ticketList(l.ticketNumbers)})`).join(", ");
    summaryLines.push({ kind: "STACKED", text: `Same bet at ${g.lines.length} lines: ${at}.`, keys: [g.key], ticketIds: [...g.ticketIds] });
  }
  for (const k of ranked) {
    if (!tiedKeys.has(k.key) && k.count >= 3 && !heavy(k.count)) {
      summaryLines.push({ kind: "WATCH", text: `${k.label} is on ${k.count} of ${plural(n, "parlay")}.`, keys: [k.key], ticketIds: [...k.ticketIds] });
    }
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
