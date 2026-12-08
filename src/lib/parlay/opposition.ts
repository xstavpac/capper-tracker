// The one implementation of "what does every final result do to two opposite bets": a middle (both win), both lose,
// a push only, or they can't both win. Pure, no imports. My Parlays' exposure (exposure.ts) and the Swap modal's
// both-can-win note (swap-classify.ts) both read it; nothing else works out a middle range.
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
export type OppositionKind = "MIDDLE" | "BOTH_LOSE" | "PUSH" | "NONE" | "PERIODS";
// `middle`: the note shown with the pair (null for NONE / PERIODS) - named for what it usually is.
export type Opposition = { kind: OppositionKind; middle: string | null };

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

// A pair's outcome in words, as My Parlays' Hedges entries say it.
export function outcomeText(o: Opposition): string {
  if (o.kind === "MIDDLE" || o.kind === "BOTH_LOSE") return o.middle!;
  if (o.kind === "PUSH") return `${o.middle}, otherwise one side loses`;
  if (o.kind === "PERIODS") return "different periods";
  return "they can't both win";
}
