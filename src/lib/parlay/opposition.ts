// The one implementation of "what does every final result do to two opposite bets": a middle (both win), both lose,
// a push only, or they can't both win. Pure, no imports. My Parlays' exposure (exposure.ts) and the Swap modal's
// both-can-win note (swap-classify.ts) both read it; nothing else works out a middle range.
//
// Results are whole numbers, and landing exactly on a whole line is a PUSH, never a win. So each possible final
// margin (two side bets) or final total (an over and an under) is graded for both bets - win, push or lose - and the
// pair is reported as:
//   MIDDLE     results where BOTH win            "middle if Miami Hurricanes wins by 6" / "... by 8–9"
//   BOTH_LOSE  results where BOTH lose           "both lose if Miami Hurricanes wins by 1–5"
//   PUSH       only a push overlaps (no result wins or loses both)   bet by bet, see below: "No total wins both: Under
//              pushes at 151 (Over loses), Over pushes at 152 (Under loses)"
//   NONE       every result: one wins, the other loses               (no note: "they can't both win")
//   PERIODS    opposite sides in different periods (R6): not on one scale, no note
// For two opposite bets only one of MIDDLE / BOTH_LOSE can exist. A margin of 0 (a tie) is left out: no league
// here ends level.
export type OppositionKind = "MIDDLE" | "BOTH_LOSE" | "PUSH" | "NONE" | "PERIODS";
// `middle`: the note shown with the pair (null for NONE / PERIODS) - named for what it usually is.
// `tag`: a MIDDLE's window alone, for the Swap Hedge tab's Middle tag ("Ole Miss by 1–6", "total 70").
export type Opposition = { kind: OppositionKind; middle: string | null; tag?: string };

export type Grade = "W" | "P" | "L";
const gradeAt = (score: number): Grade => (score > 0 ? "W" : score === 0 ? "P" : "L");
// One bet on a single quantity graded at the result x: "UP" wins above k (an Over, a home side at k = -spread),
// "DOWN" below it. Used by swap-relation.ts to grade two bets result by result (the grading stays here).
export function gradeLine(orient: "UP" | "DOWN", k: number, x: number): Grade {
  return gradeAt(orient === "UP" ? x - k : k - x);
}
const range = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);

// Contiguous runs of a sorted list of integers.
export function runs(values: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const v of values) {
    const last = out[out.length - 1];
    if (last && v === last[1] + 1) last[1] = v;
    else out.push([v, v]);
  }
  return out;
}

type Results = { both: number[]; lose: number[]; push: number[] };

// What happens at each result: `results` are the possible finals, `grade` grades both bets at one of them.
function classifyResults(results: number[], grade: (r: number) => [Grade, Grade]): Results {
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

// Two side bets (ML / spread) on opposite teams, each a spread (an ML is 0). m = team A's final margin; A's bet scores
// m + a, B's scores -m + b. Every margin that matters, graded.
export function sidesResults(a: number, b: number): Results {
  const reach = Math.ceil(Math.max(Math.abs(a), Math.abs(b))) + 2;
  const margins: number[] = [];
  for (let m = -reach; m <= reach; m++) if (m !== 0) margins.push(m);
  return classifyResults(margins, (m) => [gradeAt(m + a), gradeAt(-m + b)]);
}

export function sidesOpposition(teamA: string, a: number, teamB: string, b: number): Opposition {
  const c = sidesResults(a, b);
  // "Team A wins by 1–3 or Team B wins by 2": A's wins are m > 0, B's are m < 0.
  const byTeam = (ms: number[], verb: string) => {
    const parts: string[] = [];
    for (const [from, to] of runs(ms.filter((m) => m < 0).map((m) => -m).sort((x, y) => x - y))) parts.push(`${teamB}${verb} by ${range(from, to)}`);
    for (const [from, to] of runs(ms.filter((m) => m > 0).sort((x, y) => x - y))) parts.push(`${teamA}${verb} by ${range(from, to)}`);
    return parts.join(" or ");
  };
  if (c.both.length > 0) return { kind: "MIDDLE", middle: `middle if ${byTeam(c.both, " wins")}`, tag: byTeam(c.both, "") };
  if (c.lose.length > 0) return { kind: "BOTH_LOSE", middle: `both lose if ${byTeam(c.lose, " wins")}` };
  if (c.push.length > 0) return { kind: "PUSH", middle: sidesPushClauses(teamA, a, teamB, b) };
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
  if (c.both.length > 0) return { kind: "MIDDLE", middle: `middle if ${what} lands ${lands(c.both)}`, tag: `${what.replace(/^the /, "")} ${lands(c.both)}` };
  if (c.lose.length > 0) return { kind: "BOTH_LOSE", middle: `both lose if ${what} lands ${lands(c.lose)}` };
  if (c.push.length > 0) return { kind: "PUSH", middle: overUnderPushClauses(over, under, what === "the stat" ? "result" : "total") };
  return { kind: "NONE", middle: null };
}

// ---- A push-only pair, bet by bet (the Swap modal's notes and My Parlays' Hedges entries) ----------------------
// "push if the total lands 151–152" reads as if both bets push there; for Under 151 / Over 152 the Under pushes at 151
// while the Over loses, and the Over pushes at 152 while the Under loses. A PUSH-only pair's `middle` says, per result,
// which bet pushes and what the other does, led by what the pair can't do: "No total wins both: Under pushes at 151
// (Over loses), Over pushes at 152 (Under loses)". Both screens read this one wording (the push notes below, and
// outcomeText), so they can't drift apart. The *PushNote functions are null when the pair isn't PUSH-only (MIDDLE /
// BOTH_LOSE / NONE keep their own words).
type PushClause = { text: string; other: Grade | "P" };
function pushNote(clauses: PushClause[], noun: string): string {
  const others = clauses.map((c) => c.other);
  const lead = others.every((g) => g === "L") ? `No ${noun} wins both: ` : others.every((g) => g === "W") ? `No ${noun} loses both: ` : "";
  const s = lead + clauses.map((c) => c.text).join(", ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const fate = (g: Grade) => (g === "W" ? "wins" : "loses");

// An over at `over` and an under at `under`; `noun` names a result ("total", "result").
export function overUnderPushNote(over: number, under: number, noun: string): string | null {
  return overUnderOpposition(over, under, "").kind === "PUSH" ? overUnderPushClauses(over, under, noun) : null;
}
function overUnderPushClauses(over: number, under: number, noun: string): string {
  const lo = Math.max(0, Math.floor(Math.min(over, under)) - 2);
  const hi = Math.ceil(Math.max(over, under)) + 2;
  const clauses: PushClause[] = [];
  for (let t = lo; t <= hi; t++) {
    const o = gradeAt(t - over);
    const u = gradeAt(under - t);
    if (o === "P" && u === "P") clauses.push({ text: `both push at ${t}`, other: "P" });
    else if (o === "P") clauses.push({ text: `Over pushes at ${t} (Under ${fate(u)})`, other: u });
    else if (u === "P") clauses.push({ text: `Under pushes at ${t} (Over ${fate(o)})`, other: o });
  }
  return pushNote(clauses, noun);
}

// Two side bets on opposite teams (spreads; an ML is 0), as sidesOpposition takes them.
export function sidesPushNote(teamA: string, a: number, teamB: string, b: number): string | null {
  return sidesOpposition(teamA, a, teamB, b).kind === "PUSH" ? sidesPushClauses(teamA, a, teamB, b) : null;
}
function sidesPushClauses(teamA: string, a: number, teamB: string, b: number): string {
  const bet = (team: string, s: number) => team + " " + (s === 0 ? "ML" : s > 0 ? "+" + s : String(s));
  const betA = bet(teamA, a);
  const betB = bet(teamB, b);
  const reach = Math.ceil(Math.max(Math.abs(a), Math.abs(b))) + 2;
  const clauses: PushClause[] = [];
  // Team B's wins (m < 0) first, largest margin last, as sidesOpposition lists them.
  const margins: number[] = [];
  for (let m = -1; m >= -reach; m--) margins.push(m);
  for (let m = 1; m <= reach; m++) margins.push(m);
  for (const m of margins) {
    const ga = gradeAt(m + a);
    const gb = gradeAt(-m + b);
    const result = m > 0 ? `${teamA} wins by ${m}` : `${teamB} wins by ${-m}`;
    if (ga === "P" && gb === "P") clauses.push({ text: `both push if ${result}`, other: "P" });
    else if (ga === "P") clauses.push({ text: `${betA} pushes if ${result} (${betB} ${fate(gb)})`, other: gb });
    else if (gb === "P") clauses.push({ text: `${betB} pushes if ${result} (${betA} ${fate(ga)})`, other: ga });
  }
  return pushNote(clauses, "result");
}

// A pair's outcome in words, as My Parlays' Hedges entries say it. A push-only pair reads exactly as the Swap modal's
// note does ("No total wins both: Under pushes at 151 (Over loses), Over pushes at 152 (Under loses)").
export function outcomeText(o: Opposition): string {
  if (o.kind === "MIDDLE" || o.kind === "BOTH_LOSE" || o.kind === "PUSH") return o.middle!;
  if (o.kind === "PERIODS") return "different periods";
  return "they can't both win";
}
