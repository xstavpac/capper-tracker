// Settlement arithmetic, client-safe: how a pick's bet settles against a pair of
// scores, which slice of a game a pick's period reads, and what a pick is doing
// right now in a game still in progress. Pure functions and no imports at all,
// so a client component can use it without pulling in prisma, server modules or
// the import parser (settle-import-guard-acceptance-test.ts enforces this).
//
// The official grader (server/data/grading.ts) delegates here: gradePick and
// resolveOutcome resolve the pick's side and total side from its text and the
// score row's team names (that stays server-side - it needs the college school
// tables in lib/parse-catalog.ts), build a SettleSpec, and call settleOutcome on
// the scores segmentFromLinescore picks. settle-parity-acceptance-test.ts holds
// a frozen copy of the grader from before this split and asserts identical
// results across every bet type x period x sport the grader handles.

export type SettleOutcome = "WIN" | "LOSS" | "PUSH" | null;

// Mirrors the Period enum in prisma/schema.prisma (a string union here, so this
// file needs no @prisma/client import). settle-parity-acceptance-test.ts checks
// the two lists match.
export type SettlePeriod =
  | "FULL_GAME"
  | "FIRST_HALF"
  | "SECOND_HALF"
  | "FIRST_QUARTER"
  | "SECOND_QUARTER"
  | "THIRD_QUARTER"
  | "FOURTH_QUARTER"
  | "FIRST_PERIOD"
  | "SECOND_PERIOD"
  | "THIRD_PERIOD"
  | "REGULATION";

export const SETTLE_PERIODS: readonly SettlePeriod[] = [
  "FULL_GAME",
  "FIRST_HALF",
  "SECOND_HALF",
  "FIRST_QUARTER",
  "SECOND_QUARTER",
  "THIRD_QUARTER",
  "FOURTH_QUARTER",
  "FIRST_PERIOD",
  "SECOND_PERIOD",
  "THIRD_PERIOD",
  "REGULATION",
];

export type SegmentScore = { home: number; away: number };

// Everything settleOutcome needs about a pick, already resolved:
//   - betType: the stored BetType ("MONEYLINE", "SPREAD", "TOTAL", "TEAM_TOTAL",
//     "NRFI"; anything else never settles here and returns null).
//   - period: the stored Period. Only REGULATION changes the math (hockey 3-way);
//     every other period has already been applied by choosing which scores to pass.
//   - line: the spread / total line (stored, or parsed from the text by the caller).
//   - side: which team the pick is on, on the score row's own home/away. DRAW is
//     the draw outcome of a 3-way bet; on any other bet it counts as no side.
//   - totalSide / nrfi: the over-under and NRFI/YRFI direction read from the text.
export type SettleSpec = {
  betType: string;
  period: string;
  line: number | null;
  side: "HOME" | "AWAY" | "DRAW" | null;
  totalSide: "OVER" | "UNDER" | null;
  nrfi: "NO_RUN" | "YES_RUN" | null;
};

// A line bet against a number: above wins, below loses, exactly on it pushes.
function againstLine(value: number, line: number, direction: "OVER" | "UNDER"): "WIN" | "LOSS" | "PUSH" {
  if (value === line) return "PUSH";
  const over = value > line;
  return over === (direction === "OVER") ? "WIN" : "LOSS";
}

// Two-way moneyline. A level score pushes whichever side the pick is on (and
// with no side at all); an unlevel score with no side can't be settled.
function moneyline(side: "HOME" | "AWAY" | null, home: number, away: number): SettleOutcome {
  if (home === away) return "PUSH";
  if (side === "HOME") return home > away ? "WIN" : "LOSS";
  if (side === "AWAY") return away > home ? "WIN" : "LOSS";
  return null;
}

// Hockey 3-way (regulation-time) moneyline, on the regulation score: the draw
// wins only on a level score, and a level score loses for both teams - it is
// a result, never a push. Same rules as lib/nhl-three-way.ts's gradeThreeWay.
function threeWay(side: "HOME" | "AWAY" | "DRAW" | null, home: number, away: number): SettleOutcome {
  const level = home === away;
  if (side === "DRAW") return level ? "WIN" : "LOSS";
  if (level) return "LOSS";
  if (side === "HOME") return home > away ? "WIN" : "LOSS";
  if (side === "AWAY") return away > home ? "WIN" : "LOSS";
  return null;
}

// How a pick settles at this score pair. `home` / `away` are the scores of the
// slice the pick is on (segmentFromLinescore), or the first-inning runs for NRFI.
export function settleOutcome(spec: SettleSpec, home: number, away: number): SettleOutcome {
  const teamSide = spec.side === "HOME" || spec.side === "AWAY" ? spec.side : null;

  if (spec.period === "REGULATION") {
    if (spec.betType !== "MONEYLINE") return null;
    return threeWay(spec.side, home, away);
  }

  switch (spec.betType) {
    case "MONEYLINE":
      return moneyline(teamSide, home, away);
    case "SPREAD": {
      if (spec.line === null || teamSide === null) return null;
      // The picked team's score plus the line, against the other team's score.
      const adjusted = (teamSide === "HOME" ? home : away) + spec.line;
      const other = teamSide === "HOME" ? away : home;
      return adjusted > other ? "WIN" : adjusted < other ? "LOSS" : "PUSH";
    }
    case "TOTAL":
      if (spec.line === null || spec.totalSide === null) return null;
      return againstLine(home + away, spec.line, spec.totalSide);
    case "TEAM_TOTAL": {
      // ONE team's own score against the line, never the combined score.
      if (spec.line === null || teamSide === null || spec.totalSide === null) return null;
      return againstLine(teamSide === "HOME" ? home : away, spec.line, spec.totalSide);
    }
    case "NRFI": {
      // Combined first-inning runs, binary - no push.
      const runs = home + away;
      if (spec.nrfi === "NO_RUN") return runs === 0 ? "WIN" : "LOSS";
      if (spec.nrfi === "YES_RUN") return runs > 0 ? "WIN" : "LOSS";
      return null;
    }
    default:
      return null;
  }
}

// Same value as NCAAB_SPORT_KEY (lib/final-pick-gate.ts), kept local so this
// file imports nothing. settle-parity-acceptance-test.ts checks they match.
export const SETTLE_NCAAB_SPORT_KEY = "basketball_ncaab";
const MLB_SPORT_KEY = "baseball_mlb";
const NHL_SPORT_KEY = "icehockey_nhl";

// NCAAB plays two halves: its linescore is [1H, 2H, OT...]. Only FULL_GAME,
// FIRST_HALF and SECOND_HALF grade; quarter slots would read the halves as
// quarters (Q1 = 1H, Q3/Q4 = OT), so every other period stays ungraded.
export function ncaabGradesPeriod(period: string): boolean {
  return period === "FULL_GAME" || period === "FIRST_HALF" || period === "SECOND_HALF";
}

// The first-half (MLB: first five innings) score from a per-segment linescore,
// for when no stored first-half score is passed. Same rule persistFinalScores
// stores through firstHalfFromLinescore (odds.ts) for the ESPN sports: NHL has
// no halves, NCAAB's first entry IS the half, everyone else adds Q1 + Q2. MLB's
// entries are innings, and F5 is innings 1-5 (all five must be in).
function firstHalfFrom(sportKey: string, linescore: SegmentScore[] | null): SegmentScore | null {
  if (!linescore) return null;
  if (sportKey === MLB_SPORT_KEY) {
    if (linescore.length < 5) return null;
    let home = 0;
    let away = 0;
    for (let i = 0; i < 5; i++) {
      const s = linescore[i];
      if (!validSegment(s)) return null;
      home += s.home;
      away += s.away;
    }
    return { home, away };
  }
  if (sportKey === NHL_SPORT_KEY || linescore.length < 2) return null;
  if (sportKey === SETTLE_NCAAB_SPORT_KEY) return { home: linescore[0].home, away: linescore[0].away };
  return { home: linescore[0].home + linescore[1].home, away: linescore[0].away + linescore[1].away };
}

function validSegment(s: unknown): s is SegmentScore {
  return !!s && typeof (s as SegmentScore).home === "number" && typeof (s as SegmentScore).away === "number";
}

// The {home, away} score for the slice of the game a pick's period reads, or
// null when that slice isn't available for this game (linescore short or
// missing, first-half score never captured) or isn't graded at all (NCAAB
// quarters; hockey regulation without all three periods). Null means the pick
// stays PENDING, never a guessed grade.
//   - FULL_GAME: `full` as is (final scores include overtime / extra innings).
//   - FIRST_HALF: `firstHalf` when the caller passes one (the grader passes the
//     stored first-half / F5 score, null included); otherwise derived from the
//     linescore (see firstHalfFrom).
//   - SECOND_HALF: full minus first half, so overtime counts toward it, the way
//     books settle a 2nd-half bet.
//   - quarters / hockey periods: that entry of the linescore.
//   - REGULATION: hockey periods 1-3 summed (OT and the shootout excluded).
export function segmentFromLinescore(
  period: string,
  sportKey: string | null | undefined,
  linescores: SegmentScore[] | null,
  full: SegmentScore,
  firstHalf?: SegmentScore | null
): SegmentScore | null {
  if (sportKey === SETTLE_NCAAB_SPORT_KEY && !ncaabGradesPeriod(period)) return null;
  const line = Array.isArray(linescores) ? linescores : null;
  const at = (i: number): SegmentScore | null => {
    const s = line?.[i];
    return validSegment(s) ? { home: s.home, away: s.away } : null;
  };
  const half = (): SegmentScore | null => (firstHalf !== undefined ? firstHalf : firstHalfFrom(sportKey ?? "", line));
  switch (period) {
    case "FULL_GAME":
      return { home: full.home, away: full.away };
    case "FIRST_HALF":
      return half();
    case "SECOND_HALF": {
      const h = half();
      return h ? { home: full.home - h.home, away: full.away - h.away } : null;
    }
    case "FIRST_QUARTER":
    case "FIRST_PERIOD":
      return at(0);
    case "SECOND_QUARTER":
    case "SECOND_PERIOD":
      return at(1);
    case "THIRD_QUARTER":
    case "THIRD_PERIOD":
      return at(2);
    case "FOURTH_QUARTER":
      return at(3);
    case "REGULATION": {
      const p = [at(0), at(1), at(2)];
      if (!p[0] || !p[1] || !p[2]) return null;
      return { home: p[0].home + p[1].home + p[2].home, away: p[0].away + p[1].away + p[2].away };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Provisional (in-progress) state: what a pick would settle as if the game
// ended at the current score.

export type ProvisionalOutcome = "WINNING" | "LOSING" | "TIED" | "PENDING";

export type ProvisionalGameState = {
  // The live feed's status (ScoreGame.status in odds.ts).
  status: "preview" | "live" | "final" | "postponed" | "cancelled";
  sportKey: string;
  // The period the game is in, 1-based in the feed's own unit: quarter (NBA,
  // WNBA, NFL, NCAAF), half (NCAAB), period (NHL), inning (MLB). Past the last
  // regulation period in overtime / extra innings. Null when the feed gives none.
  currentPeriod: number | null;
  // The current full-game score, or null when the feed has none.
  score: SegmentScore | null;
  // The period clock as the feed shows it ("4:32" mm:ss left, or "45.2" seconds
  // left), ESPN sports only; null / absent when the feed gives none.
  clock?: string | null;
  // MLB only: "Top" / "Middle" / "Bottom" / "End" of the current inning.
  inningHalf?: string | null;
};

const QUARTER_SPORTS = new Set(["basketball_nba", "basketball_wnba", "americanfootball_nfl", "americanfootball_ncaaf"]);

// Which of the feed's periods a pick's slice spans, inclusive (`last` Infinity =
// through the end of the game, overtime included). Null when the slice has no
// live meaning for the sport (an NHL half, an NCAAB quarter) - the pick then
// stays PENDING live. NRFI is the first inning, whatever the stored period.
export function segmentPeriodRange(spec: Pick<SettleSpec, "betType" | "period">, sportKey: string): { first: number; last: number } | null {
  if (spec.betType === "NRFI") return sportKey === MLB_SPORT_KEY ? { first: 1, last: 1 } : null;
  const hockey = sportKey === NHL_SPORT_KEY;
  const quarters = QUARTER_SPORTS.has(sportKey);
  switch (spec.period) {
    case "FULL_GAME":
      return { first: 1, last: Infinity };
    case "FIRST_HALF":
      if (sportKey === MLB_SPORT_KEY) return { first: 1, last: 5 };
      if (sportKey === SETTLE_NCAAB_SPORT_KEY) return { first: 1, last: 1 };
      return quarters ? { first: 1, last: 2 } : null;
    case "SECOND_HALF":
      if (sportKey === MLB_SPORT_KEY) return { first: 6, last: Infinity };
      if (sportKey === SETTLE_NCAAB_SPORT_KEY) return { first: 2, last: Infinity };
      return quarters ? { first: 3, last: Infinity } : null;
    case "FIRST_QUARTER":
      return quarters ? { first: 1, last: 1 } : null;
    case "SECOND_QUARTER":
      return quarters ? { first: 2, last: 2 } : null;
    case "THIRD_QUARTER":
      return quarters ? { first: 3, last: 3 } : null;
    case "FOURTH_QUARTER":
      return quarters ? { first: 4, last: 4 } : null;
    case "FIRST_PERIOD":
      return hockey ? { first: 1, last: 1 } : null;
    case "SECOND_PERIOD":
      return hockey ? { first: 2, last: 2 } : null;
    case "THIRD_PERIOD":
      return hockey ? { first: 3, last: 3 } : null;
    case "REGULATION":
      return hockey ? { first: 1, last: 3 } : null;
    default:
      return null;
  }
}

const PROVISIONAL: Record<"WIN" | "LOSS" | "PUSH", ProvisionalOutcome> = { WIN: "WINNING", LOSS: "LOSING", PUSH: "TIED" };

// An over/under while its slice is still being played. A running total only goes
// up, so the current number is not a result: the pick stays PENDING until the
// number has passed the line, and from then on it can't reverse - the Over is
// WINNING, the Under LOSING. Landing exactly on the line is not past it.
// Below the line, a full-game total / team total then goes by livePaceOutcome
// (provisionalOutcome); period totals stay PENDING.
// The one rule for every live over/under the score feed can value (TOTAL, and
// TEAM_TOTAL with its team's own score), in the browser and in the grade-picks
// cron's live snapshot alike (both through provisionalOutcome). Live display only:
// official grading is settleOutcome's and never reads this.
export function liveOverUnderOutcome(value: number, line: number, direction: "OVER" | "UNDER"): ProvisionalOutcome {
  if (value <= line) return "PENDING";
  return direction === "OVER" ? "WINNING" : "LOSING";
}

const isOverUnder = (betType: string) => betType === "TOTAL" || betType === "TEAM_TOTAL";

// Minutes in one regulation period of the clocked sports (the feed's own unit:
// quarters, NCAAB halves, NHL periods), and how many periods regulation has.
const PERIOD_MINUTES: Record<string, number> = {
  basketball_nba: 12,
  basketball_wnba: 10,
  americanfootball_nfl: 15,
  americanfootball_ncaaf: 15,
  [SETTLE_NCAAB_SPORT_KEY]: 20,
  [NHL_SPORT_KEY]: 20,
};
const REGULATION_PERIODS: Record<string, number> = {
  basketball_nba: 4,
  basketball_wnba: 4,
  americanfootball_nfl: 4,
  americanfootball_ncaaf: 4,
  [SETTLE_NCAAB_SPORT_KEY]: 2,
  [NHL_SPORT_KEY]: 3,
  [MLB_SPORT_KEY]: 9,
};

// Minutes left on a period clock: "4:32" -> 4.53, "45.2" (seconds, the last
// minute) -> 0.75. Null when it can't be read.
export function clockMinutesLeft(clock: string | null | undefined): number | null {
  const c = (clock ?? "").trim();
  const mmss = /^(\d{1,2}):(\d{2})(?:\.\d+)?$/.exec(c);
  if (mmss) return Number(mmss[1]) + Number(mmss[2]) / 60;
  const secs = /^(\d{1,2}(?:\.\d+)?)$/.exec(c);
  if (secs) return Number(secs[1]) / 60;
  return null;
}

// How far the game is into a pick's slice, in the sport's own unit: game
// minutes for the clocked sports, half-innings for MLB. Null when the feed
// can't tell (no period). A clock that can't be read counts only the periods
// already finished (never more than has been played).
function sliceElapsed(range: { first: number }, game: ProvisionalGameState): number | null {
  const p = game.currentPeriod;
  if (p === null) return null;
  if (game.sportKey === MLB_SPORT_KEY) {
    const half = (game.inningHalf ?? "").toLowerCase();
    const done = half.startsWith("end") ? 2 * p : half.startsWith("mid") || half.startsWith("bot") ? 2 * p - 1 : 2 * (p - 1);
    return done - 2 * (range.first - 1);
  }
  const len = PERIOD_MINUTES[game.sportKey];
  if (len === undefined) return null;
  const left = clockMinutesLeft(game.clock);
  return (p - range.first) * len + (left === null ? 0 : Math.max(0, len - left));
}

// ---------------------------------------------------------------------------
// Pace: a full-game total or team total that has not passed its line yet
//
// Below the line, the running number alone says nothing (a total only goes up), so the pick is
// valued on its pace: projected = current number / fraction of regulation played. Over is
// WINNING when the projection is above the line, LOSING below; Under the other way round; exactly
// on the line reads TIED. Overtime and extra innings count as the game nearly over (the fraction
// is capped at 1, so the projection is the current number). Live display only: grading never
// reads this. Game totals and team totals only - period totals (1H, Q1, F5, P1 ...) keep
// liveOverUnderOutcome alone, and player props never get here (settleOutcome can't settle them).

// How much of regulation must be played before pace counts; until then the pick stays PENDING,
// so the first minutes' swings don't move the line.
//   NBA / WNBA / NCAAB: 10% (NBA ~4.8 of 48 minutes, WNBA and NCAAB 4 of 40)
//   NFL / NCAAF: 15% (9 of 60 minutes: 6:00 left in Q1)
//   NHL: 15% (9 of 60 minutes into P1)
//   MLB: 15% of 18 half-innings (from the middle of the 2nd)
export const PACE_MIN_FRACTION: Record<string, number> = {
  basketball_nba: 0.1,
  basketball_wnba: 0.1,
  [SETTLE_NCAAB_SPORT_KEY]: 0.1,
  americanfootball_nfl: 0.15,
  americanfootball_ncaaf: 0.15,
  [NHL_SPORT_KEY]: 0.15,
  [MLB_SPORT_KEY]: 0.15,
};

// The fraction of regulation played, 0..1, or null when the feed can't tell. Clocked sports need a
// readable period clock (counting only finished periods would undercount the time and inflate the
// projection). MLB counts half-innings, a half in progress as half played. Past regulation
// (overtime, extra innings): 1.
export function fractionPlayed(game: ProvisionalGameState): number | null {
  const p = game.currentPeriod;
  const regulation = REGULATION_PERIODS[game.sportKey];
  if (p === null || regulation === undefined) return null;
  if (p > regulation) return 1;
  if (game.sportKey === MLB_SPORT_KEY) {
    const half = (game.inningHalf ?? "").toLowerCase();
    let done: number;
    if (half.startsWith("end")) done = 2 * p;
    else if (half.startsWith("mid")) done = 2 * p - 1;
    else if (half.startsWith("bot")) done = 2 * p - 0.5;
    else if (half.startsWith("top")) done = 2 * p - 1.5;
    else return null;
    return Math.min(1, Math.max(0, done / (2 * regulation)));
  }
  const len = PERIOD_MINUTES[game.sportKey];
  const left = clockMinutesLeft(game.clock);
  if (len === undefined || left === null) return null;
  const elapsed = (p - 1) * len + Math.max(0, len - Math.min(len, left));
  return Math.min(1, Math.max(0, elapsed / (regulation * len)));
}

// The number projected to the end of regulation at the current pace, or null while it's too early
// (PACE_MIN_FRACTION) or the feed can't tell how far along the game is.
export function paceProjection(value: number, game: ProvisionalGameState): number | null {
  const f = fractionPlayed(game);
  const min = PACE_MIN_FRACTION[game.sportKey];
  if (f === null || min === undefined || f < min || f <= 0) return null;
  return value / f;
}

// A full-game over/under below its line, valued on pace (see above).
export function livePaceOutcome(value: number, line: number, direction: "OVER" | "UNDER", game: ProvisionalGameState): ProvisionalOutcome {
  const projected = paceProjection(value, game);
  if (projected === null) return "PENDING";
  const diff = Math.round((projected - line) * 1e6);
  if (diff === 0) return "TIED";
  return (diff > 0) === (direction === "OVER") ? "WINNING" : "LOSING";
}

// How far into the slice a spread waits before it is valued live, in
// sliceElapsed's unit, or null for a sport with no such measure.
//   - full game: the game's first segment - Q1 (NBA, WNBA, NFL, NCAAF), P1 (NHL),
//     the first 10 minutes (NCAAB, whose halves are 20), three innings (MLB:
//     from the top of the 4th);
//   - a period slice (1H, F5, Q1-Q4, P1-P3, 2H): halfway through it.
export function spreadWaitFor(range: { first: number; last: number }, sportKey: string): number | null {
  const regulation = REGULATION_PERIODS[sportKey];
  if (regulation === undefined) return null;
  const mlb = sportKey === MLB_SPORT_KEY;
  if (range.first === 1 && range.last === Infinity) {
    if (mlb) return 6;
    if (sportKey === SETTLE_NCAAB_SPORT_KEY) return 10;
    return PERIOD_MINUTES[sportKey] ?? null;
  }
  const periods = (range.last === Infinity ? regulation : Math.min(range.last, regulation)) - range.first + 1;
  if (periods <= 0) return null;
  return mlb ? periods : (periods * (PERIOD_MINUTES[sportKey] ?? 0)) / 2;
}

// A spread is held PENDING early in its slice: at 0-0 every favourite would
// read Losing and every underdog Winning, a tip-off cliff that is not a result.
// True once the slice is far enough along (spreadWaitFor) to value it live.
// Live display only: official grading is settleOutcome's and never reads this.
export function liveSpreadReady(range: { first: number; last: number }, game: ProvisionalGameState): boolean {
  const wait = spreadWaitFor(range, game.sportKey);
  const elapsed = sliceElapsed(range, game);
  return wait !== null && elapsed !== null && elapsed >= wait;
}

// What the pick is doing right now. `segment` is the slice's score from
// segmentFromLinescore when the feed carried a linescore for it, else null.
//   - game not started (or postponed / cancelled): PENDING.
//   - the slice hasn't started yet (a 2H pick during the 1st half): PENDING.
//   - a linescore-derived slice score: settled on it.
//   - no linescore, game inside a slice that starts at the opening period
//     (full game, 1H / F5, Q1, P1, regulation, NRFI): the current score IS the
//     slice's score so far - settled on that.
//   - no linescore otherwise (slice over, or a slice starting later such as Q3
//     or 2H, where the current score includes earlier periods): PENDING.
//   - a would-be PUSH reads TIED: a level moneyline mid-game is headed for
//     overtime, not a push, and an exact landing on a line can still move.
// A hockey 3-way pick level in regulation reads WINNING for the draw and
// LOSING for either team - that is how it settles if regulation ended now.
// A final game reads the same way; the official result is settleOutcome's.
// Over/unders whose slice is still in play are the exception: see
// liveOverUnderOutcome (PENDING until the number passes the line) - except that a
// full-game total or team total below its line goes by its pace (livePaceOutcome)
// once enough of regulation is played. Spreads in
// play wait for liveSpreadReady (the slice's first segment, or half of a
// period slice) before they read Winning / Losing / Tied.
export function provisionalOutcome(
  spec: SettleSpec,
  segment: SegmentScore | null,
  game: ProvisionalGameState
): ProvisionalOutcome {
  if (game.status !== "live" && game.status !== "final") return "PENDING";
  const range = segmentPeriodRange(spec, game.sportKey);
  if (!range) return "PENDING";
  const p = game.status === "final" ? Infinity : game.currentPeriod;

  let scores: SegmentScore | null = null;
  if (p !== null && p < range.first) return "PENDING";
  if (segment) {
    scores = segment;
  } else if (range.first === 1 && game.score && (range.last === Infinity || (p !== null && p <= range.last))) {
    scores = game.score;
  }
  if (!scores) return "PENDING";

  // An over/under whose slice is still in play (live, and the feed's period inside
  // or unknown for the slice) follows liveOverUnderOutcome. A slice already over
  // (a 1H total in Q3 from the linescore) and a final game settle as usual.
  const sliceInPlay = game.status === "live" && (p === null || p <= range.last);
  if (sliceInPlay && spec.betType === "SPREAD" && !liveSpreadReady(range, game)) return "PENDING";
  if (sliceInPlay && isOverUnder(spec.betType) && spec.period !== "REGULATION") {
    if (spec.line === null || spec.totalSide === null) return "PENDING";
    let value: number;
    if (spec.betType === "TOTAL") value = scores.home + scores.away;
    else if (spec.side === "HOME" || spec.side === "AWAY") value = spec.side === "HOME" ? scores.home : scores.away;
    else return "PENDING";
    const passed = liveOverUnderOutcome(value, spec.line, spec.totalSide);
    // Past the line is a result; below it, a full-game total goes by its pace (livePaceOutcome).
    if (passed !== "PENDING" || spec.period !== "FULL_GAME") return passed;
    return livePaceOutcome(value, spec.line, spec.totalSide, game);
  }

  const outcome = settleOutcome(spec, scores.home, scores.away);
  return outcome ? PROVISIONAL[outcome] : "PENDING";
}

// ---------------------------------------------------------------------------
// Units

// Units returned on a win for `units` risked at American `odds`: +150 pays
// units * 1.5, -110 pays units * 100/110. The one formula behind
// unitsWonOnBet (server/data/stats.ts) and winUnits (lib/pick-display.ts).
// odds 0 is not a real price; this formula is kept as is for it (Infinity) -
// callers that can see it guard it, as winUnits does.
export function unitsWonOnBet(units: number, odds: number): number {
  if (odds > 0) return units * (odds / 100);
  return units * (100 / Math.abs(odds));
}

// unitsWonOnBet with odds 0 (no real price) paying nothing.
export function winUnits(units: number, odds: number): number {
  if (odds === 0) return 0;
  return unitsWonOnBet(units, odds);
}
