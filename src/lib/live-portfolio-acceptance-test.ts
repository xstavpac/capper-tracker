// computeLivePortfolio (lib/live-portfolio.ts): the /picks live portfolio's math.
// Run: npx tsx src/lib/live-portfolio-acceptance-test.ts
import { computeLivePortfolio, progressLabel, type LivePortfolioRow, type ScoresBySport } from "@/lib/live-portfolio";
import type { SettleSpec } from "@/lib/settle";
import type { ScoreGame } from "@/server/data/odds";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const NBA = "basketball_nba";
const MLB = "baseball_mlb";
const T = "2026-11-30T00:30:00.000Z";
const NOW = new Date("2026-11-30T02:00:00.000Z");

const spec = (s: Partial<SettleSpec>): SettleSpec => ({ betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null, ...s });

let n = 0;
function row(r: Partial<LivePortfolioRow>): LivePortfolioRow {
  n++;
  return {
    id: "p" + n,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: "Los Angeles Lakers",
    awayTeam: "Boston Celtics",
    gameTimeIso: T,
    gameNumber: null,
    status: "PENDING",
    netUnits: null,
    spec: spec({}),
    ...r,
  };
}

function game(g: Partial<ScoreGame> & { home?: number; away?: number }): ScoreGame {
  const homeTeam = g.homeTeam ?? "Los Angeles Lakers";
  const awayTeam = g.awayTeam ?? "Boston Celtics";
  return {
    id: g.id ?? "g1",
    homeTeam,
    awayTeam,
    status: g.status ?? "live",
    scores: g.home === undefined ? null : [{ name: homeTeam, score: String(g.home) }, { name: awayTeam, score: String(g.away) }],
    commenceTime: g.commenceTime ?? T,
    inningHalf: g.inningHalf ?? null,
    inningOrdinal: g.inningOrdinal ?? null,
    innings: null,
    segments: g.segments ?? null,
    period: g.period ?? null,
    clock: g.clock ?? null,
    fetchedAt: g.fetchedAt ?? NOW.toISOString(),
  };
}

const live = (rows: LivePortfolioRow[], scores: ScoresBySport) => computeLivePortfolio(rows, scores, NOW);
const stateOf = (rows: LivePortfolioRow[], scores: ScoresBySport, id: string) => live(rows, scores).perPick.get(id)?.state;

// Lakers (home) 82, Celtics (away) 74, Q3 4:32.
const q3 = game({ home: 82, away: 74, period: 3, clock: "4:32", segments: [{ home: 25, away: 20 }, { home: 30, away: 30 }, { home: 27, away: 24 }] });
const nbaLive: ScoresBySport = { [NBA]: [q3] };

// --- settled + live + pending mix, ROI denominator
{
  const rows = [
    row({ id: "w", status: "WIN", netUnits: 0.91, spec: null }),
    row({ id: "l", status: "LOSS", units: 2, netUnits: -2, spec: null }),
    row({ id: "push", status: "PUSH", netUnits: 0, spec: null }),
    row({ id: "lw", odds: 150 }), // Lakers ML, winning: +1.5
    row({ id: "later", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz", gameTimeIso: "2026-11-30T03:00:00.000Z" }),
  ];
  const later = game({ id: "g2", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz", status: "preview", commenceTime: "2026-11-30T03:00:00.000Z" });
  const p = live(rows, { [NBA]: [q3, later] });
  check("mix: net = 0.91 - 2 + 0 + 1.5", p.netUnits, 0.41);
  check("mix: at risk = settled W/L/P (1+2+1) + live winning (1); pending excluded", p.unitsAtRisk, 5);
  check("mix: ROI = net / at risk", p.roiPct, 8.2);
  check("mix: counts", p.counts, { winning: 1, losing: 0, tied: 0, pending: 1, awaitingGrade: 0, settled: 3 });
  check("mix: live state + score label", p.perPick.get("lw"), { state: "WINNING", scoreLabel: "Q3 4:32 · Celtics 74–82 Lakers" });
  check("mix: preview game reads Pending", p.perPick.get("later")?.state, "PENDING");
}

// --- bet types
check("spread: Celtics +3.5 down 8 -> LOSING", stateOf([row({ id: "s", betType: "SPREAD", spec: spec({ betType: "SPREAD", side: "AWAY", line: 3.5 }) })], nbaLive, "s"), "LOSING");
check("spread: Celtics +8 at -8 -> TIED (not PUSH)", stateOf([row({ id: "s", betType: "SPREAD", spec: spec({ betType: "SPREAD", side: "AWAY", line: 8 }) })], nbaLive, "s"), "TIED");
check("total: over 150.5 at 156 -> WINNING", stateOf([row({ id: "t", betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "OVER", line: 150.5 }) })], nbaLive, "t"), "WINNING");
check("total: under 150.5 at 156 -> LOSING", stateOf([row({ id: "t", betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "UNDER", line: 150.5 }) })], nbaLive, "t"), "LOSING");
check("team total: Lakers over 80.5 at 82 -> WINNING", stateOf([row({ id: "tt", betType: "TEAM_TOTAL", spec: spec({ betType: "TEAM_TOTAL", side: "HOME", totalSide: "OVER", line: 80.5 }) })], nbaLive, "tt"), "WINNING");
// The sum (156) is past 80.5; Celtics' own 74 is not, so the Over is valued on the Celtics' own pace:
// Q3 4:32 is 31.47 of 48 minutes, 74 projects to ~112.9. Against 115.5 that is LOSING; the sum
// (156, projecting ~238) would have read WINNING.
check("team total reads one team, not the sum: Celtics over 115.5 at 74 in Q3 4:32 -> LOSING (pace ~112.9)", stateOf([row({ id: "tt", betType: "TEAM_TOTAL", spec: spec({ betType: "TEAM_TOTAL", side: "AWAY", totalSide: "OVER", line: 115.5 }) })], nbaLive, "tt"), "LOSING");

// --- over/unders in play (liveOverUnderOutcome): PENDING until the number passes the line,
// and a PENDING over/under adds nothing to the net or to units at risk. Browser and cron share this.
{
  const tip: ScoresBySport = { [NBA]: [game({ home: 0, away: 0, period: 1, clock: "12:00" })] };
  const ouRows = [
    row({ id: "o", betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "OVER", line: 235.5 }) }),
    row({ id: "u", betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "UNDER", line: 235.5 }) }),
  ];
  const p = live(ouRows, tip);
  check("tip-off 0-0: Over 235.5 -> PENDING (was LOSING)", p.perPick.get("o")?.state, "PENDING");
  check("tip-off 0-0: Under 235.5 -> PENDING (was WINNING)", p.perPick.get("u")?.state, "PENDING");
  check("tip-off 0-0: two open over/unders move the net by 0", p.netUnits, 0);
  check("tip-off 0-0: nothing at risk yet", p.unitsAtRisk, 0);
  check("tip-off 0-0: counts read 2 pending, 0 winning, 0 losing", [p.counts.pending, p.counts.winning, p.counts.losing], [2, 0, 0]);
  const q1: ScoresBySport = { [NBA]: [game({ home: 18, away: 26, period: 1, clock: "3:10" })] };
  // Q1 3:10 left: 8.83 of 48 minutes played (18%), 44 points -> on pace for ~239.
  check("Q1 18-26 at 3:10: Over 235.5 -> WINNING (on pace for ~239)", stateOf(ouRows, q1, "o"), "WINNING");
  check("Q1 18-26 at 3:10: Under 235.5 -> LOSING", stateOf(ouRows, q1, "u"), "LOSING");
  const early: ScoresBySport = { [NBA]: [game({ home: 6, away: 8, period: 1, clock: "9:00" })] };
  check("Q1 9:00 (6% played): Over 235.5 stays PENDING", stateOf(ouRows, early, "o"), "PENDING");
  const halftimeSlow: ScoresBySport = { [NBA]: [game({ home: 52, away: 50, period: 2, clock: "0:00" })] };
  const ht = live(ouRows, halftimeSlow);
  check("halftime 52-50: Over 235.5 LOSING, Under WINNING (on pace for 204)", [ht.perPick.get("o")?.state, ht.perPick.get("u")?.state], ["LOSING", "WINNING"]);
  check("halftime 52-50: counts 1 winning, 1 losing, 0 pending", [ht.counts.winning, ht.counts.losing, ht.counts.pending], [1, 1, 0]);
  check("halftime 52-50: net = Under's win - Over's unit", ht.netUnits, Math.round((100 / 110 - 1) * 100) / 100);
  // A player prop on the same game stays pending (no settle math), whatever the pace.
  check("player prop at halftime -> PENDING", stateOf([row({ id: "pp", betType: "PLAYER_PROP", spec: spec({ betType: "PLAYER_PROP" }) })], halftimeSlow, "pp"), "PENDING");
  // Past the line: 82 + 74 = 156 > 150.5.
  const past = [
    row({ id: "o", units: 2, betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "OVER", line: 150.5 }) }),
    row({ id: "u", units: 1, betType: "TOTAL", spec: spec({ betType: "TOTAL", side: null, totalSide: "UNDER", line: 150.5 }) }),
  ];
  const pp = live(past, nbaLive);
  check("past the line: Over WINNING, Under LOSING", [pp.perPick.get("o")?.state, pp.perPick.get("u")?.state], ["WINNING", "LOSING"]);
  check("past the line: net = Over's win - Under's units", pp.netUnits, Math.round((2 * (100 / 110) - 1) * 100) / 100);
}
{
  const tiedGame: ScoresBySport = { [NBA]: [game({ home: 60, away: 60, period: 3, clock: "1:00" })] };
  const p = live([row({ id: "ml", units: 2 })], tiedGame);
  check("tied ML mid-game -> TIED, not PUSH", p.perPick.get("ml")?.state, "TIED");
  check("tied ML: 0 net, units at risk (pushes stay in the denominator)", [p.netUnits, p.unitsAtRisk, p.roiPct], [0, 2, 0]);
}
check("losing ML: -units", live([row({ id: "a", spec: spec({ side: "AWAY" }), units: 3 })], nbaLive).netUnits, -3);
check("player prop (no settle math) -> Pending, not at risk", live([row({ id: "pp", betType: "PLAYER_PROP", spec: spec({ betType: "PLAYER_PROP" }) })], nbaLive).counts.pending, 1);
check("no spec (unresolvable side) -> Pending", stateOf([row({ id: "ns", spec: null })], nbaLive, "ns"), "PENDING");

// --- segment picks, with and without segments
check("Q1 spread with segments, in Q3: Lakers -2.5 on Q1 25-20 -> WINNING", stateOf([row({ id: "q1", betType: "SPREAD", spec: spec({ betType: "SPREAD", period: "FIRST_QUARTER", line: -2.5 }) })], nbaLive, "q1"), "WINNING");
check("Q1 spread without segments, in Q3 -> Pending (slice over, no linescore)", stateOf([row({ id: "q1", betType: "SPREAD", spec: spec({ betType: "SPREAD", period: "FIRST_QUARTER", line: -2.5 }) })], { [NBA]: [game({ home: 82, away: 74, period: 3 })] }, "q1"), "PENDING");
check("Q4 pick during Q3 (later slice) -> Pending", stateOf([row({ id: "q4", spec: spec({ period: "FOURTH_QUARTER" }) })], nbaLive, "q4"), "PENDING");
check("1H ML with segments, in Q3: 55-50 -> WINNING", stateOf([row({ id: "h1", spec: spec({ period: "FIRST_HALF" }) })], nbaLive, "h1"), "WINNING");
check("1H ML without segments, in Q2: current score is the half so far", stateOf([row({ id: "h1", spec: spec({ period: "FIRST_HALF", side: "AWAY" }) })], { [NBA]: [game({ home: 40, away: 44, period: 2 })] }, "h1"), "WINNING");
check("1H ML without segments, in Q3 -> Pending", stateOf([row({ id: "h1", spec: spec({ period: "FIRST_HALF" }) })], { [NBA]: [game({ home: 82, away: 74, period: 3 })] }, "h1"), "PENDING");
check("2H ML without segments, in Q3 -> Pending", stateOf([row({ id: "h2", spec: spec({ period: "SECOND_HALF" }) })], { [NBA]: [game({ home: 82, away: 74, period: 3 })] }, "h2"), "PENDING");
check("2H ML with segments, in Q3: 2H 27-24 -> WINNING", stateOf([row({ id: "h2", spec: spec({ period: "SECOND_HALF" }) })], nbaLive, "h2"), "WINNING");

// --- reversed orientation (neutral site): the feed lists the pick's home team as away
{
  const flipped = game({ homeTeam: "Boston Celtics", awayTeam: "Los Angeles Lakers", home: 74, away: 82, period: 3, clock: "4:32", segments: [{ home: 20, away: 25 }, { home: 30, away: 30 }, { home: 24, away: 27 }] });
  const scores = { [NBA]: [flipped] };
  check("reversed: Lakers (pick's home) ML -> WINNING", stateOf([row({ id: "r" })], scores, "r"), "WINNING");
  check("reversed: Lakers -2.5 Q1 reads the flipped segment -> WINNING", stateOf([row({ id: "r", betType: "SPREAD", spec: spec({ betType: "SPREAD", period: "FIRST_QUARTER", line: -2.5 }) })], scores, "r"), "WINNING");
  check("reversed: label in the pick's own away/home", live([row({ id: "r" })], scores).perPick.get("r")?.scoreLabel, "Q3 4:32 · Celtics 74–82 Lakers");
}

// --- awaiting grade
{
  const final = game({ status: "final", home: 110, away: 104, segments: [{ home: 25, away: 20 }] });
  const p = live([row({ id: "f", odds: 120 }), row({ id: "fl", spec: spec({ side: "AWAY" }) })], { [NBA]: [final] });
  check("final, ungraded: AWAITING_GRADE with Final label", p.perPick.get("f"), { state: "AWAITING_GRADE", scoreLabel: "Final · Celtics 104–110 Lakers" });
  check("final, ungraded: counted on the final score (+1.2 - 1)", [p.netUnits, p.unitsAtRisk, p.counts.awaitingGrade], [0.2, 2, 2]);
  const graded = live([row({ id: "g", status: "WIN", netUnits: 0.91, spec: null })], { [NBA]: [final] });
  check("graded pick on a final game counts once, as settled", [graded.netUnits, graded.counts.settled, graded.counts.awaitingGrade], [0.91, 1, 0]);
}

// --- no double counting: every row lands in exactly one bucket
{
  const rows = [row({ id: "a" }), row({ id: "b", status: "LOSS", netUnits: -1, spec: null }), row({ id: "c", spec: spec({ period: "FOURTH_QUARTER" }) })];
  const p = live(rows, nbaLive);
  const c = p.counts;
  check("buckets sum to the row count", c.winning + c.losing + c.tied + c.pending + c.awaitingGrade + c.settled, 3);
  check("perPick has one entry per row", p.perPick.size, 3);
}

// --- MLB inning label, NRFI on the first inning
{
  const mlb = (g: Partial<ScoreGame> & { home?: number; away?: number }) =>
    game({ homeTeam: "New York Yankees", awayTeam: "Boston Red Sox", ...g });
  const mrow = (r: Partial<LivePortfolioRow>) => row({ sportKey: MLB, homeTeam: "New York Yankees", awayTeam: "Boston Red Sox", ...r });
  const g6 = mlb({ home: 3, away: 1, inningHalf: "Top", inningOrdinal: "6th", segments: [{ home: 1, away: 0 }, { home: 0, away: 0 }, { home: 2, away: 1 }, { home: 0, away: 0 }, { home: 0, away: 0 }, { home: 0, away: 0 }] });
  check("MLB progress label: T6", progressLabel(g6, MLB), "T6");
  check("NRFI after a 1st-inning run -> LOSING", stateOf([mrow({ id: "n", betType: "NRFI", spec: spec({ betType: "NRFI", side: null, nrfi: "NO_RUN" }) })], { [MLB]: [g6] }, "n"), "LOSING");
  const g1 = mlb({ home: 0, away: 0, inningHalf: "Bottom", inningOrdinal: "1st", segments: [{ home: 0, away: 0 }] });
  check("NRFI scoreless in the 1st -> WINNING", stateOf([mrow({ id: "n", betType: "NRFI", spec: spec({ betType: "NRFI", side: null, nrfi: "NO_RUN" }) })], { [MLB]: [g1] }, "n"), "WINNING");
  check("F5 ML in the 6th with innings -> settled on innings 1-5 (Yankees 3-1)", stateOf([mrow({ id: "f5", spec: spec({ period: "FIRST_HALF" }) })], { [MLB]: [g6] }, "f5"), "WINNING");
  check("doubleheader: game 2 pick never matches game 1", stateOf([mrow({ id: "dh", gameNumber: 2 })], { [MLB]: [{ ...g6, gameNumber: 1 }] }, "dh"), "PENDING");
}

// --- matching window: same matchup 24h away is a different game
check(
  "feed game 24h from the pick (series) -> no match, Pending",
  stateOf([row({ id: "x" })], { [NBA]: [game({ home: 82, away: 74, period: 3, commenceTime: "2026-12-01T00:30:00.000Z" })] }, "x"),
  "PENDING"
);

// --- empty slate
{
  const p = live([], {});
  check("empty slate", [p.netUnits, p.unitsAtRisk, p.roiPct, p.perPick.size, p.counts], [0, 0, null, 0, { winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, settled: 0 }]);
}

// --- progress labels
check("NHL OT label", progressLabel(game({ period: 4, clock: "2:10" }), "icehockey_nhl"), "OT 2:10");
check("NCAAB half label", progressLabel(game({ period: 2, clock: "11:05" }), "basketball_ncaab"), "2H 11:05");
check("NBA double OT", progressLabel(game({ period: 6, clock: "" }), NBA), "2OT");

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll live portfolio checks passed");
