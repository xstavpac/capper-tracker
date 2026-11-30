// Parity: the settlement math moved to lib/settle.ts (settleOutcome,
// segmentFromLinescore) grades exactly as the grader did before the move.
//
// LEGACY below is a verbatim copy of gradePick, segmentScore and resolveOutcome
// from server/data/grading.ts at origin/main 74c9bcd, the commit before the
// move (only renamed: legacyGradePick / legacySegmentScore /
// legacyResolveOutcome). It is frozen on purpose - never update it to match
// grading.ts; if this test fails, the refactor changed a result. The side and
// text helpers it calls (textPickedSide, pickedSideOnScoreRow, betScope, ...)
// were not part of the move and are imported as they are.
//
// A generated grid - every sport the grader reads x every bet type x every
// stored Period x stored side (none / HOME / AWAY / DRAW) x stored line (none,
// so it is parsed from the text, and lines that land exactly on the score) x
// pick text (side, no side, both teams, period-scoped, unsupported segment,
// 3-way wording) x game rows (wins, losses, level scores, overtime, shootout,
// linescore missing / short / malformed, no first-half or first-inning score,
// neutral-site reversed row, same-mascot matchups) - goes through:
//   1. resolveOutcome (now delegating) vs legacyResolveOutcome,
//   2. gradePick (now delegating) vs legacyGradePick on the full-game score,
//   3. the explicit new path settleSpecForPick -> settleOutcome vs legacyGradePick,
// and every result must be identical. Coverage checks make sure the grid
// really reaches WIN, LOSS and PUSH for every bet type, the NHL 3-way draw,
// NCAAB halves and MLB F5 / NRFI. Also checked: the local period list and
// NCAAB key in lib/settle.ts against the schema / final-pick-gate, the derived
// first half against odds.ts's firstHalfFromLinescore, and both units helpers
// against the formulas they replaced.
//
// No database and no network (grading.ts imports prisma but nothing here
// queries). Run with: npx tsx src/server/data/settle-parity-acceptance-test.ts
import { Period, type GameResult, type PickedSide } from "@prisma/client";
import { gradePick, resolveOutcome, settleSpecForPick, textPickedSide, pickedSideOnScoreRow } from "@/server/data/grading";
import { firstHalfFromLinescore, LIVE_SPORTS } from "@/server/data/odds";
import { betScope, extractLine, nrfiSide, totalSideFromText } from "@/lib/bet-line";
import { gradeThreeWay, threeWayWording } from "@/lib/nhl-three-way";
import { NCAAB_SPORT_KEY } from "@/lib/final-pick-gate";
import {
  settleOutcome,
  segmentFromLinescore,
  SETTLE_PERIODS,
  SETTLE_NCAAB_SPORT_KEY,
  unitsWonOnBet,
  winUnits,
  type SegmentScore,
} from "@/lib/settle";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) {
    failures++;
    if (failures <= 40) console.log(`FAIL: ${label}${detail ? "  " + detail : ""}`);
  }
}
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

// ---- LEGACY (frozen copy, see header) -------------------------------------
type GradeOutcome = "WIN" | "LOSS" | "PUSH" | null;
const SIDE_BET_TYPES = ["MONEYLINE", "SPREAD", "TEAM_TOTAL"];
type GradableGameResult = {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  firstFiveHomeScore: number | null;
  firstFiveAwayScore: number | null;
  firstInningHomeScore: number | null;
  firstInningAwayScore: number | null;
  linescoreJson: GameResult["linescoreJson"];
  sportKey?: string;
};

function legacyGradePick(
  betType: string,
  betDetail: string,
  line: number | null,
  homeTeam: string,
  awayTeam: string,
  homeScore: number,
  awayScore: number,
  // Which side this pick landed on, captured once at import time (see
  // schema.prisma's Pick.pickedSide comment) - authoritative when present,
  // since resolveGameAndOdds already refused to set it for anything
  // ambiguous. Falls back to the text-match heuristic below only for picks
  // that predate this field (pickedSide null/undefined).
  pickedSide?: PickedSide | null
): GradeOutcome {
  const detail = betDetail.toLowerCase();

  // Last-resort guard: a pick whose text scopes it to a game segment with no
  // score source at all (a lone inning outside MLB's F5 path) must not fall
  // through to the branches below, which grade against whatever score pair
  // the caller passed. resolveOutcome already handles this (and picks the
  // right segment's scores for quarters / periods / halves); this keeps a
  // direct gradePick call safe too. NRFI is first-inning-scoped and exempt.
  if (betType !== "NRFI" && betScope(betDetail) === "UNSUPPORTED_SEGMENT") return null;

  let pickedHome: boolean;
  let pickedAway: boolean;
  if (pickedSide) {
    pickedHome = pickedSide === "HOME";
    pickedAway = pickedSide === "AWAY";
  } else {
    // No side on record: read it from the text (textPickedSide). Text that
    // answers to both teams is not a side - the branches below would grade
    // it as the home team's, whichever team the pick was on - so a bet graded
    // on a side stays PENDING for a manual grade instead.
    const fromText = textPickedSide(betDetail, homeTeam, awayTeam);
    if (fromText.ambiguous && SIDE_BET_TYPES.includes(betType)) return null;
    pickedHome = fromText.home;
    pickedAway = fromText.away;
  }

  if (betType === "MONEYLINE") {
    if (pickedHome && homeScore > awayScore) return "WIN";
    if (pickedHome && homeScore < awayScore) return "LOSS";
    if (pickedAway && awayScore > homeScore) return "WIN";
    if (pickedAway && awayScore < homeScore) return "LOSS";
    if (homeScore === awayScore) return "PUSH";
    return null;
  }

  if (betType === "SPREAD") {
    // Prefer the line stored at pick-creation time; older picks fall back to
    // regex-parsing it out of the free-text betDetail.
    const spread = line ?? extractLine("SPREAD", detail);
    if (spread === null) return null;

    if (pickedHome) {
      const adjusted = homeScore + spread;
      if (adjusted > awayScore) return "WIN";
      if (adjusted < awayScore) return "LOSS";
      return "PUSH";
    }
    if (pickedAway) {
      const adjusted = awayScore + spread;
      if (adjusted > homeScore) return "WIN";
      if (adjusted < homeScore) return "LOSS";
      return "PUSH";
    }
    return null;
  }

  if (betType === "TOTAL") {
    const totalLine = line ?? extractLine("TOTAL", detail);
    if (totalLine === null) return null;
    const actual = homeScore + awayScore;
    const side = totalSideFromText(detail);
    const isOver = side === "OVER";
    const isUnder = side === "UNDER";

    if (isOver) {
      if (actual > totalLine) return "WIN";
      if (actual < totalLine) return "LOSS";
      return "PUSH";
    }
    if (isUnder) {
      if (actual < totalLine) return "WIN";
      if (actual > totalLine) return "LOSS";
      return "PUSH";
    }
    return null;
  }

  if (betType === "TEAM_TOTAL") {
    // A team total is ONE team's own score vs a line - never the combined
    // score TOTAL uses above. Reuses the exact same pickedHome/pickedAway
    // (pickedSide when present, else the mascot/school-name text-match
    // fallback) every other team-specific bet type already relies on, so a
    // team total's side is resolved identically to how a Moneyline/Spread
    // pick's side is - not a separate, parallel mechanism. Confirmed as a
    // real, already-happened bug during the Team Total investigation: 7 real
    // logged team-total picks had been silently graded against the combined
    // score (TOTAL's logic) before this branch existed.
    const totalLine = line ?? extractLine("TEAM_TOTAL", detail);
    if (totalLine === null) return null;
    const teamScore = pickedHome ? homeScore : pickedAway ? awayScore : null;
    if (teamScore === null) return null;
    const side = totalSideFromText(detail);
    const isOver = side === "OVER";
    const isUnder = side === "UNDER";

    if (isOver) {
      if (teamScore > totalLine) return "WIN";
      if (teamScore < totalLine) return "LOSS";
      return "PUSH";
    }
    if (isUnder) {
      if (teamScore < totalLine) return "WIN";
      if (teamScore > totalLine) return "LOSS";
      return "PUSH";
    }
    return null;
  }

  if (betType === "NRFI") {
    // Binary market on combined (both teams') first-inning runs - no push.
    // homeScore/awayScore here are the game's first-inning scores, not final
    // (see gradePendingPicks, which selects the score source by betType).
    const runsScored = homeScore + awayScore;
    const side = nrfiSide(detail);

    if (side === "NO_RUN") return runsScored === 0 ? "WIN" : "LOSS";
    if (side === "YES_RUN") return runsScored > 0 ? "WIN" : "LOSS";
    return null;
  }

  return null;
}

function legacySegmentScore(period: string, game: GradableGameResult): SegmentScore | null {
  const firstHalf =
    game.firstFiveHomeScore !== null && game.firstFiveAwayScore !== null
      ? { home: game.firstFiveHomeScore, away: game.firstFiveAwayScore }
      : null;
  const line = game.linescoreJson as unknown as SegmentScore[] | null;
  const at = (i: number): SegmentScore | null => {
    if (!Array.isArray(line)) return null;
    const s = line[i];
    return s && typeof s.home === "number" && typeof s.away === "number" ? { home: s.home, away: s.away } : null;
  };
  switch (period) {
    case "FULL_GAME":
      return { home: game.homeScore, away: game.awayScore };
    case "FIRST_HALF":
      return firstHalf;
    case "SECOND_HALF":
      return firstHalf ? { home: game.homeScore - firstHalf.home, away: game.awayScore - firstHalf.away } : null;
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
      // Hockey regulation time: periods 1-3 only. ESPN appends overtime as a
      // 4th entry and the shootout as a 5th, which are exactly what a 3-way
      // bet excludes. All three periods must be present.
      const p = [at(0), at(1), at(2)];
      if (!p[0] || !p[1] || !p[2]) return null;
      return { home: p[0].home + p[1].home + p[2].home, away: p[0].away + p[1].away + p[2].away };
    }
    default:
      return null;
  }
}

function legacyResolveOutcome(
  pick: {
    betType: string;
    period: string;
    betDetail: string | null;
    homeTeam: string;
    awayTeam: string;
    line: number | null;
    pickedSide?: PickedSide | null;
  },
  game: GradableGameResult
): GradeOutcome {
  // By team, never by position: the score row may list the pick's teams the other way round (a neutral site).
  const side = pickedSideOnScoreRow(pick, game);
  if (side === "UNMATCHED") return null;
  const runGrade = (home: number, away: number): GradeOutcome =>
    legacyGradePick(pick.betType, pick.betDetail ?? pick.homeTeam, pick.line, game.homeTeam, game.awayTeam, home, away, side);

  // NCAAB plays two halves: its stored linescoreJson is [1H, 2H, OT...], and
  // firstFive* holds linescore[0] (firstHalfFromLinescore, odds.ts). Only
  // FULL_GAME, FIRST_HALF and SECOND_HALF grade. SECOND_HALF is final - 1H, so
  // OT is folded in exactly as for NFL/NCAAF/NBA/WNBA (and as books settle a
  // 2nd-half bet). Every other period stays PENDING: segmentScore's quarter
  // slots would read the halves as quarters (Q1 = 1H, Q3/Q4 = OT). Mirrored in
  // segmentUnmatchedReason (lib/pending-pick-reason.ts).
  if (
    game.sportKey === NCAAB_SPORT_KEY &&
    pick.period !== "FULL_GAME" &&
    pick.period !== "FIRST_HALF" &&
    pick.period !== "SECOND_HALF"
  )
    return null;

  // NRFI has its own dedicated first-inning score source and ignores period.
  if (pick.betType === "NRFI") {
    if (game.firstInningHomeScore === null || game.firstInningAwayScore === null) return null;
    return runGrade(game.firstInningHomeScore, game.firstInningAwayScore);
  }

  // Re-derive the pick's game-segment scope from its text (bet-line.ts's
  // betScope, the same "always re-read from betDetail" pattern) and reconcile
  // it with the stored Period:
  //  - UNSUPPORTED_SEGMENT (a lone inning outside MLB's F5 path, etc.): no
  //    score source exists at all -> null, stays PENDING.
  //  - the text names a segment the pick wasn't stored with (an old pick from
  //    before quarter/period Periods existed, or an importer miss): don't
  //    grade off a slice the importer never assigned -> null. New picks carry
  //    the right Period, so this only ever hits legacy rows.
  // With the game's sport, so an NHL pick's bare "1P"/"2P"/"3P" reads as the
  // period it names (bet-line.ts). A legacy NHL row stored FULL_GAME with that
  // text now hits the mismatch below and stays PENDING instead of grading off
  // the full-game score; rows already graded are never re-read here.
  const scope = betScope(pick.betDetail, LIVE_SPORTS.find((s) => s.key === game.sportKey)?.label);
  if (scope === "UNSUPPORTED_SEGMENT") return null;

  // Hockey 3-way moneyline (lib/nhl-three-way.ts): graded on the regulation
  // score alone, and a level score is a result, not a push - the draw wins and
  // both teams lose. Only ever a MONEYLINE; anything else stored with this
  // period, or text that also names a single period, is left PENDING.
  if (pick.period === "REGULATION") {
    if (pick.betType !== "MONEYLINE" || scope !== "FULL_GAME") return null;
    const reg = legacySegmentScore("REGULATION", game);
    if (!reg) return null;
    const onDraw = side === "DRAW" || (!side && threeWayWording(pick.betDetail) === "DRAW");
    if (onDraw) return gradeThreeWay("DRAW", reg.home, reg.away);
    // A team pick: gradePick's own side resolution (the stored pickedSide, or
    // its text match for a row without one), then a level score is a LOSS.
    const twoWay = runGrade(reg.home, reg.away);
    return twoWay === "PUSH" ? "LOSS" : twoWay;
  }

  if (scope !== "FULL_GAME" && scope !== pick.period) return null;

  const seg = legacySegmentScore(pick.period, game);
  if (!seg) return null;
  return runGrade(seg.home, seg.away);
}

// ---- the grid --------------------------------------------------------------

type Matchup = { home: string; away: string; h: string[]; a: string[] };
const MATCHUPS: Record<string, Matchup[]> = {
  basketball_nba: [{ home: "Boston Celtics", away: "Miami Heat", h: ["Celtics"], a: ["Heat"] }],
  basketball_wnba: [{ home: "Las Vegas Aces", away: "New York Liberty", h: ["Aces"], a: ["Liberty"] }],
  americanfootball_nfl: [{ home: "Kansas City Chiefs", away: "Buffalo Bills", h: ["Chiefs"], a: ["Bills"] }],
  americanfootball_ncaaf: [
    { home: "Alabama Crimson Tide", away: "Auburn Tigers", h: ["Alabama", "Tide", "Bama"], a: ["Auburn", "Tigers"] },
    { home: "Clemson Tigers", away: "LSU Tigers", h: ["Clemson"], a: ["LSU", "Tigers"] },
  ],
  basketball_ncaab: [
    { home: "Duke Blue Devils", away: "Arizona State Sun Devils", h: ["Duke", "Devils"], a: ["Arizona State"] },
    { home: "Kentucky Wildcats", away: "Kansas Jayhawks", h: ["Wildcats"], a: ["Jayhawks"] },
  ],
  icehockey_nhl: [{ home: "Edmonton Oilers", away: "Calgary Flames", h: ["Oilers"], a: ["Flames"] }],
  baseball_mlb: [
    { home: "New York Yankees", away: "Toronto Blue Jays", h: ["Yankees"], a: ["Jays", "BlueJays"] },
    { home: "Boston Red Sox", away: "Chicago White Sox", h: ["Red Sox"], a: ["White Sox"] },
  ],
  americanfootball_cfl: [{ home: "Toronto Argonauts", away: "BC Lions", h: ["Argonauts"], a: ["Lions"] }],
};

const sum = (ls: SegmentScore[]) => ls.reduce((t, s) => ({ home: t.home + s.home, away: t.away + s.away }), { home: 0, away: 0 });
const L = (pairs: [number, number][]) => pairs.map(([home, away]) => ({ home, away }));

// Per-segment score shapes per sport family: [linescore, label].
const SHAPES: Record<string, [SegmentScore[], string][]> = {
  quarters: [
    [L([[25, 24], [28, 26], [30, 29], [27, 28]]), "home by 3"],
    [L([[20, 27], [21, 14], [24, 24], [22, 22]]), "level 1H"],
    [L([[7, 7], [3, 10], [14, 7], [7, 7], [3, 0]]), "level after Q4, home wins OT"],
    [L([[10, 3], [7, 7], [0, 14], [3, 3]]), "away by 7"],
    [L([[0, 0], [3, 3], [7, 7], [0, 0]]), "level final (NFL tie)"],
  ],
  halves: [
    [L([[38, 35], [37, 37]]), "home by 3"],
    [L([[30, 30], [32, 40]]), "level 1H, away wins"],
    [L([[35, 33], [30, 32], [10, 8]]), "level after 2H, home wins OT"],
  ],
  periods: [
    [L([[1, 0], [1, 1], [2, 1]]), "home by 2 in regulation"],
    [L([[0, 1], [1, 0], [1, 1]]), "level after 3, no OT entry"],
    [L([[1, 1], [0, 0], [1, 1], [1, 0]]), "level after 3, home wins OT"],
    [L([[0, 1], [1, 1], [1, 0], [0, 0], [0, 1]]), "level through OT, away wins shootout"],
    [L([[0, 0], [2, 0], [0, 3]]), "away by 1"],
  ],
};
const FAMILY: Record<string, keyof typeof SHAPES | "mlb"> = {
  basketball_nba: "quarters",
  basketball_wnba: "quarters",
  americanfootball_nfl: "quarters",
  americanfootball_ncaaf: "quarters",
  americanfootball_cfl: "quarters",
  basketball_ncaab: "halves",
  icehockey_nhl: "periods",
  baseball_mlb: "mlb",
};

type Row = GradableGameResult & { label: string };

function gameRows(sportKey: string, m: Matchup): Row[] {
  const base = { homeTeam: m.home, awayTeam: m.away, sportKey };
  const rows: Row[] = [];
  const family = FAMILY[sportKey];
  if (family === "mlb") {
    const mlb: [number, number, [number, number] | null, [number, number] | null, string][] = [
      [5, 3, [3, 1], [0, 0], "home win, scoreless 1st"],
      [2, 6, [2, 2], [1, 0], "away win, level F5, run in 1st"],
      [4, 4, [1, 3], [0, 2], "level (suspended)"],
      [7, 1, null, null, "no F5 / 1st-inning capture"],
      [3, 2, [3, 2], null, "F5 only"],
    ];
    for (const [hs, as, f5, fi, label] of mlb) {
      rows.push({
        ...base,
        homeScore: hs,
        awayScore: as,
        firstFiveHomeScore: f5 ? f5[0] : null,
        firstFiveAwayScore: f5 ? f5[1] : null,
        firstInningHomeScore: fi ? fi[0] : null,
        firstInningAwayScore: fi ? fi[1] : null,
        linescoreJson: null,
        label,
      });
    }
  } else {
    for (const [ls, label] of SHAPES[family]) {
      const full = sum(ls);
      const fh = firstHalfFromLinescore(sportKey, ls);
      const mk = (over: Partial<Row>, suffix: string): Row => ({
        ...base,
        homeScore: full.home,
        awayScore: full.away,
        firstFiveHomeScore: fh ? fh.home : null,
        firstFiveAwayScore: fh ? fh.away : null,
        firstInningHomeScore: null,
        firstInningAwayScore: null,
        linescoreJson: ls as unknown as GameResult["linescoreJson"],
        label: label + suffix,
        ...over,
      });
      rows.push(mk({}, ""));
      rows.push(mk({ linescoreJson: null }, ", no linescore"));
      rows.push(mk({ linescoreJson: ls.slice(0, 2) as unknown as GameResult["linescoreJson"] }, ", short linescore"));
      rows.push(mk({ firstFiveHomeScore: null, firstFiveAwayScore: null }, ", no first half"));
      rows.push(
        mk({ linescoreJson: [{ home: "1", away: 0 }, ...ls.slice(1)] as unknown as GameResult["linescoreJson"] }, ", malformed linescore entry")
      );
      rows.push(mk({ linescoreJson: { periods: ls } as unknown as GameResult["linescoreJson"] }, ", linescore not an array"));
    }
  }
  // The same game, the score row listing the teams the other way round (a neutral site).
  const first = rows[0];
  const ls0 = Array.isArray(first.linescoreJson) ? (first.linescoreJson as unknown as SegmentScore[]) : null;
  rows.push({
    ...first,
    homeTeam: first.awayTeam,
    awayTeam: first.homeTeam,
    homeScore: first.awayScore,
    awayScore: first.homeScore,
    firstFiveHomeScore: first.firstFiveAwayScore,
    firstFiveAwayScore: first.firstFiveHomeScore,
    firstInningHomeScore: first.firstInningAwayScore,
    firstInningAwayScore: first.firstInningHomeScore,
    linescoreJson: ls0 ? (ls0.map((s) => ({ home: s.away, away: s.home })) as unknown as GameResult["linescoreJson"]) : null,
    label: first.label + ", reversed row",
  });
  // A row with no sport key attached (callers that pass a bare GameResult).
  rows.push({ ...first, sportKey: undefined, label: first.label + ", no sportKey" });
  return rows;
}

const TEMPLATES: Record<string, string[]> = {
  MONEYLINE: ["{H} ML", "{A} ML", "ML", "{H} {A} ML", "{H} 1H ML", "{A} 1Q ML", "{H} F5 ML", "{A} 1P ML", "{H} 3-way", "{A} regulation", "Draw 3-way", "Tie regulation", "{H} draw no bet", "{H} 2H ML", "{H} 3rd inning ML", "{A} 2P ML"],
  SPREAD: ["{H} -3.5", "{A} +3", "{H} -3", "{A} +7", "{H} 1H -1.5", "{A} 2H +2.5", "{H} Q3 -0.5", "{H} 2P +1.5", "{H} {A} -2", "{H} 3rd inning -0.5", "{A} spread", "-1.5"],
  TOTAL: ["Over 220.5", "Under 6", "o5.5", "u45", "Total 45", "1H Over 110", "F5 Under 4.5", "Q2 Over 50", "3P Under 1.5", "O/U 6.5", "Over", "{H} {A} Over 7", "2H Under 100.5"],
  TEAM_TOTAL: ["{H} Over 110.5", "{A} TT Under 3.5", "{H} 1H Over 20.5", "{H} {A} Over 5", "{A} team total o2", "{H} Over"],
  NRFI: ["NRFI", "YRFI", "{H} NRFI", "no run first inning", "yes run 1st inning", "first inning"],
  PLAYER_PROP: ["Jayson Tatum Over 25.5 Points"],
  ANYTIME_TD: ["Patrick Mahomes anytime TD"],
};

// Stored lines worth trying for a row: none (parsed from the text) and lines
// that land exactly on - or half a point either side of - its scores.
function storedLines(betType: string, g: Row): (number | null)[] {
  const fh = g.firstFiveHomeScore !== null && g.firstFiveAwayScore !== null ? { home: g.firstFiveHomeScore, away: g.firstFiveAwayScore } : null;
  const d = g.homeScore - g.awayScore;
  if (betType === "SPREAD") return [null, -d, d, -d + 0.5, -d - 0.5, 0, fh ? fh.away - fh.home : 1.5];
  if (betType === "TOTAL") {
    const t = g.homeScore + g.awayScore;
    return [null, t, t - 0.5, t + 0.5, fh ? fh.home + fh.away : 0.5];
  }
  if (betType === "TEAM_TOTAL") return [null, g.homeScore, g.awayScore, g.homeScore - 0.5, fh ? fh.home : 1];
  return [null, 3];
}

const SIDES: (PickedSide | null | undefined)[] = [undefined, null, "HOME", "AWAY", "DRAW"];
const PERIODS = Object.values(Period) as string[];

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let fixtures = 0;
let directCalls = 0;

for (const sportKey of Object.keys(MATCHUPS)) {
  for (const m of MATCHUPS[sportKey]) {
    const rows = gameRows(sportKey, m);
    const texts = (t: string) => {
      const out = new Set<string>();
      for (const h of m.h) for (const a of m.a) out.add(t.replace("{H}", h).replace("{A}", a));
      return [...out];
    };
    for (const [betType, templates] of Object.entries(TEMPLATES)) {
      const details: (string | null)[] = [...templates.flatMap(texts), null];
      for (const g of rows) {
        for (const line of storedLines(betType, g)) {
          for (const betDetail of details) {
            for (const pickedSide of SIDES) {
              // gradePick direct, on the full-game score (no period in play).
              const detail = betDetail ?? m.home;
              const legacyDirect = legacyGradePick(betType, detail, line, g.homeTeam, g.awayTeam, g.homeScore, g.awayScore, pickedSide);
              const newDirect = gradePick(betType, detail, line, g.homeTeam, g.awayTeam, g.homeScore, g.awayScore, pickedSide);
              const spec = settleSpecForPick(betType, detail, line, g.homeTeam, g.awayTeam, pickedSide);
              const viaSpec = spec ? settleOutcome(spec, g.homeScore, g.awayScore) : null;
              directCalls++;
              if (legacyDirect !== newDirect || legacyDirect !== viaSpec) {
                check(`gradePick ${sportKey} ${betType} "${detail}" line=${line} side=${pickedSide} [${g.label}]`, false, `legacy=${legacyDirect} new=${newDirect} spec=${viaSpec}`);
              }
              for (const period of PERIODS) {
                const pick = { betType, period, betDetail, homeTeam: m.home, awayTeam: m.away, line, pickedSide };
                const before = legacyResolveOutcome(pick, g);
                const after = resolveOutcome(pick, g);
                fixtures++;
                bump(`${betType}:${before}`);
                if (before !== null) {
                  // Rows with no sportKey skip the NCAAB guard (before and after alike), so only keyed rows count here.
                  if (g.sportKey) bump(`period:${period}:${sportKey}:graded`);
                  if (period === "REGULATION") {
                    const draw = pickedSide === "DRAW" || (!pickedSide && threeWayWording(betDetail) === "DRAW");
                    bump(`3way:${draw ? "draw" : "team"}:${before}`);
                  }
                }
                if (before !== after) {
                  check(`resolveOutcome ${sportKey} ${betType} ${period} "${betDetail}" line=${line} side=${pickedSide} [${g.label}]`, false, `legacy=${before} new=${after}`);
                }
              }
            }
          }
        }
      }
    }
  }
}

console.log(`${failures === 0 ? "PASS" : "FAIL"}: ${fixtures} resolveOutcome fixtures + ${directCalls} gradePick fixtures, legacy vs settle - ${failures} mismatch(es)`);

// Coverage: the grid has to actually reach every result, not just agree on nulls.
for (const bt of ["MONEYLINE", "SPREAD", "TOTAL", "TEAM_TOTAL"]) {
  for (const o of ["WIN", "LOSS", "PUSH"]) expect(`grid reaches ${bt} ${o}`, (tally.get(`${bt}:${o}`) ?? 0) > 0, true);
}
expect("grid reaches NRFI WIN", (tally.get("NRFI:WIN") ?? 0) > 0, true);
expect("grid reaches NRFI LOSS", (tally.get("NRFI:LOSS") ?? 0) > 0, true);
expect("NRFI never pushes", tally.get("NRFI:PUSH") ?? 0, 0);
expect("props never grade here", (tally.get("PLAYER_PROP:WIN") ?? 0) + (tally.get("PLAYER_PROP:LOSS") ?? 0) + (tally.get("ANYTIME_TD:WIN") ?? 0), 0);
expect("grid reaches NHL 3-way draw WIN", (tally.get("3way:draw:WIN") ?? 0) > 0, true);
expect("grid reaches NHL 3-way draw LOSS", (tally.get("3way:draw:LOSS") ?? 0) > 0, true);
expect("grid reaches NHL 3-way team WIN", (tally.get("3way:team:WIN") ?? 0) > 0, true);
expect("grid reaches NHL 3-way team LOSS", (tally.get("3way:team:LOSS") ?? 0) > 0, true);
expect("NHL 3-way never pushes", (tally.get("3way:draw:PUSH") ?? 0) + (tally.get("3way:team:PUSH") ?? 0), 0);
for (const p of ["FULL_GAME", "FIRST_HALF", "SECOND_HALF"]) expect(`NCAAB ${p} grades`, (tally.get(`period:${p}:basketball_ncaab:graded`) ?? 0) > 0, true);
for (const p of ["FIRST_QUARTER", "SECOND_QUARTER", "THIRD_QUARTER", "FOURTH_QUARTER", "FIRST_PERIOD", "REGULATION"]) {
  expect(`NCAAB ${p} never grades`, tally.get(`period:${p}:basketball_ncaab:graded`) ?? 0, 0);
}
expect("MLB F5 (FIRST_HALF) grades", (tally.get("period:FIRST_HALF:baseball_mlb:graded") ?? 0) > 0, true);
for (const p of ["FIRST_QUARTER", "SECOND_QUARTER", "THIRD_QUARTER", "FOURTH_QUARTER", "SECOND_HALF"]) {
  expect(`NBA ${p} grades`, (tally.get(`period:${p}:basketball_nba:graded`) ?? 0) > 0, true);
}
for (const p of ["FIRST_PERIOD", "SECOND_PERIOD", "THIRD_PERIOD", "REGULATION"]) {
  expect(`NHL ${p} grades`, (tally.get(`period:${p}:icehockey_nhl:graded`) ?? 0) > 0, true);
}

// lib/settle.ts's local copies of shared constants.
expect("SETTLE_PERIODS matches the schema's Period enum", [...SETTLE_PERIODS].sort(), [...PERIODS].sort());
expect("SETTLE_NCAAB_SPORT_KEY matches NCAAB_SPORT_KEY", SETTLE_NCAAB_SPORT_KEY, NCAAB_SPORT_KEY);

// The derived first half (no stored score passed) is the rule persistFinalScores stores.
let halfChecks = 0;
let halfMismatch = 0;
const halfShapes: SegmentScore[][] = [...SHAPES.quarters, ...SHAPES.halves, ...SHAPES.periods].map(([ls]) => ls);
halfShapes.push(L([[1, 2]]), []);
for (const s of LIVE_SPORTS) {
  if (s.key === "baseball_mlb") continue;
  for (const ls of halfShapes) {
    const derived = segmentFromLinescore("FIRST_HALF", s.key, ls, sum(ls));
    const stored = firstHalfFromLinescore(s.key, ls);
    halfChecks++;
    if (JSON.stringify(derived) !== JSON.stringify(stored)) halfMismatch++;
  }
}
expect(`derived first half = firstHalfFromLinescore (${halfChecks} linescores)`, halfMismatch, 0);
expect("MLB F5 derived from innings 1-5", segmentFromLinescore("FIRST_HALF", "baseball_mlb", L([[1, 0], [0, 0], [2, 1], [0, 0], [0, 3], [4, 0]]), { home: 7, away: 4 }), { home: 3, away: 4 });
expect("MLB F5 needs all five innings", segmentFromLinescore("FIRST_HALF", "baseball_mlb", L([[1, 0], [0, 0], [2, 1], [0, 0]]), { home: 3, away: 1 }), null);
expect("MLB 2H = full minus F5", segmentFromLinescore("SECOND_HALF", "baseball_mlb", L([[1, 0], [0, 0], [2, 1], [0, 0], [0, 3], [4, 0]]), { home: 7, away: 4 }), { home: 4, away: 0 });
expect("NCAAB quarters never derive", segmentFromLinescore("FIRST_QUARTER", "basketball_ncaab", L([[30, 28], [35, 40]]), { home: 65, away: 68 }), null);

// Units: one formula behind both helpers, same values as the code it replaced.
const legacyUnitsWonOnBet = (units: number, odds: number) => (odds > 0 ? units * (odds / 100) : units * (100 / Math.abs(odds)));
const legacyWinUnits = (units: number, odds: number) => (odds === 0 ? 0 : odds > 0 ? units * (odds / 100) : units * (100 / Math.abs(odds)));
let unitMismatch = 0;
let unitChecks = 0;
for (const units of [0, 0.5, 1, 1.25, 2, 3, 5, 10]) {
  for (const odds of [-10000, -600, -250, -110, -105, -100, 0, 100, 101, 120, 150, 250, 1000, 25000]) {
    unitChecks++;
    if (!Object.is(unitsWonOnBet(units, odds), legacyUnitsWonOnBet(units, odds))) unitMismatch++;
    if (!Object.is(winUnits(units, odds), legacyWinUnits(units, odds))) unitMismatch++;
  }
}
expect(`unitsWonOnBet / winUnits unchanged (${unitChecks} unit x odds pairs)`, unitMismatch, 0);

if (failures > 0) {
  console.log(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nAll settle parity checks passed.");
