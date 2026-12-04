// Team profiles (PR 3): the cover / over-under / moneyline math (lib/team-betting-records.ts) - pushes on an
// exact landing, and the same game read correctly from the HOME and the AWAY team's side - plus parsing ESPN's
// /record and /statistics into the profile's record and stats fields.
//
// No DB, no network. Run with:
//   npx tsx src/server/data/team-profiles-acceptance-test.ts
import { coverResult, totalResult, computeTeamBettingRecords, lastTenOneGoalLosses, lastTenResults, lastTenStraightUp, teamView, type LineGame } from "@/lib/team-betting-records";
import { pickTeamStats, statisticsValues, recordStatValues, TEAM_PROFILE_STATS } from "@/lib/team-profile-stats";
import { parseRecord } from "@/server/data/team-profiles";
import { PRO_TEAM_LEAGUES } from "@/lib/team-identity";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const day = (n: number) => new Date(Date.UTC(2026, 10, n, 0, 0, 0));
// H = home team "1", A = away team "2"; lines are home-perspective.
const g = (n: number, hs: number, as: number, spreadHome: number | null, total: number | null, mlHome: number | null = null, mlAway: number | null = null, home = "1", away = "2"): LineGame => ({
  gameDate: day(n),
  homeEspnId: home,
  awayEspnId: away,
  homeScore: hs,
  awayScore: as,
  closeSpreadHome: spreadHome,
  closeTotal: total,
  closeMlHome: mlHome,
  closeMlAway: mlAway,
});

// ---- 1. Single-game rules ----
expect("cover: margin + spread > 0 W, < 0 L, = 0 P", [coverResult(3, -2.5), coverResult(2, -2.5), coverResult(3, -3), coverResult(-1, 1.5), coverResult(-2, 1.5), coverResult(-7, 7)], ["W", "L", "P", "W", "L", "P"]);
expect("total: above O, below U, exactly on P", [totalResult(7, 6.5), totalResult(6, 6.5), totalResult(220, 220), totalResult(41, 41.5)], ["O", "U", "P", "U"]);
expect("float lines never miss an exact landing", [coverResult(0.1 + 0.2 - 0.3, 0), totalResult(0.1 * 3 * 10, 3)], ["P", "P"]);

// ---- 2. The same game from both sides ----
{
  // Home 24 - away 21, home -3: the home side pushes exactly; so does the away side (+3, lost by 3).
  const push = [g(1, 24, 21, -3, 45)];
  const home = computeTeamBettingRecords("1", push);
  const away = computeTeamBettingRecords("2", push);
  expect("push on -3 / +3 from both sides", [home.ats.all, home.ats.home, away.ats.all, away.ats.away], [{ w: 0, l: 0, p: 1 }, { w: 0, l: 0, p: 1 }, { w: 0, l: 0, p: 1 }, { w: 0, l: 0, p: 1 }]);
  expect("push on the total for both teams (45 = 45)", [home.ou.all, away.ou.all], [{ o: 0, u: 0, p: 1 }, { o: 0, u: 0, p: 1 }]);

  // NHL puck line: away favourite -1.5 (home +1.5). Away wins 4-2: away covers, home doesn't.
  const pl = [g(2, 2, 4, 1.5, 6.5, 150, -180)];
  expect("puck line: away -1.5 winning by 2 covers; home +1.5 losing by 2 doesn't", [
    computeTeamBettingRecords("2", pl).ats.away,
    computeTeamBettingRecords("1", pl).ats.home,
  ], [{ w: 1, l: 0, p: 0 }, { w: 0, l: 1, p: 0 }]);
  expect("teamView flips the home line for the away side", [teamView("1", pl[0])!.spread, teamView("2", pl[0])!.spread], [1.5, -1.5]);
  expect("ML: away favourite won, home underdog lost", [computeTeamBettingRecords("2", pl).ml, computeTeamBettingRecords("1", pl).ml], [
    { fav: { w: 1, l: 0 }, dog: { w: 0, l: 0 } },
    { fav: { w: 0, l: 0 }, dog: { w: 0, l: 1 } },
  ]);

  // MLB reverse run line: home favourite (-126) at +1.5 loses by 1 -> still covers.
  const rl = [g(3, 3, 4, 1.5, 8, -126, 104, "30", "17")];
  expect("reverse run line: home +1.5 losing by 1 covers, and lost as ML favourite", [computeTeamBettingRecords("30", rl).ats.home, computeTeamBettingRecords("30", rl).ml.fav], [
    { w: 1, l: 0, p: 0 },
    { w: 0, l: 1 },
  ]);
}

// ---- 3. A season for team "1" (home and away, pushes, missing lines, ties) ----
{
  const season: LineGame[] = [
    g(1, 110, 100, -5.5, 210.5, -220, 180), // H: margin +10 vs -5.5 W; total 210 U; fav W
    g(2, 100, 105, -2, 200, -130, 110), // H: margin -5 vs -2 L; total 205 O; fav L
    g(3, 98, 101, 3, 199, 120, -140, "3", "1"), // A (away, line home +3 -> team -3): margin +3 vs -3 P; total 199 P; team ML -140 fav W
    g(4, 90, 95, -4, 190, -170, 145, "4", "1"), // A: team +4, margin +5 W; total 185 U; team ML +145 dog W
    g(5, 99, 99, -1, null, -110, -110), // H tie-like (NFL-style 99-99): margin 0 vs -1 L; no total; pick'em ML -> neither
    g(6, 120, 100, null, 215, null, null), // H: no spread, no ML; total 220 O
    g(7, 50, 60, -7, 100, -300, 250, "5", "6"), // another team's game: ignored
  ];
  const r = computeTeamBettingRecords("1", season);
  expect("ATS overall / home / away", [r.ats.all, r.ats.home, r.ats.away], [{ w: 2, l: 2, p: 1 }, { w: 1, l: 2, p: 0 }, { w: 1, l: 0, p: 1 }]);
  expect("O/U overall / home / away", [r.ou.all, r.ou.home, r.ou.away], [{ o: 2, u: 2, p: 1 }, { o: 2, u: 1, p: 0 }, { o: 0, u: 1, p: 1 }]);
  expect("ML fav / dog (pick'em and no-ML games excluded)", r.ml, { fav: { w: 2, l: 1 }, dog: { w: 1, l: 0 } });
  expect("fewer than 10 games: last 10 = all", [r.ats.last10, r.ou.last10], [r.ats.all, r.ou.all]);
}

// ---- 4. Last 10 = the 10 most recent by date, input order irrelevant ----
{
  // 12 home games: the 2 OLDEST are covers, the 10 newest are non-covers.
  const games = Array.from({ length: 12 }, (_, i) => (i < 2 ? g(i + 1, 10, 0, -1.5, 5) : g(i + 1, 0, 10, -1.5, 5)));
  const shuffled = [games[5], games[0], games[11], games[1], ...games.slice(2, 5), ...games.slice(6, 11)];
  const r = computeTeamBettingRecords("1", shuffled);
  expect("last 10 skips the 2 oldest covers", [r.ats.all, r.ats.last10, r.ou.last10], [{ w: 2, l: 10, p: 0 }, { w: 0, l: 10, p: 0 }, { o: 10, u: 0, p: 0 }]);
  // + a newer tie: the last ten are that tie and the 9 newest losses (the oldest loss drops out).
  expect("NFL straight-up last ten, with a tie", lastTenStraightUp("1", [...shuffled, g(13, 17, 17, -3, 40)]), "0-9-1");
}

// ---- 5. ESPN /record (Carolina, real shape 2026-12-03) and /statistics ----
{
  const item = (type: string, summary: string, stats: Record<string, number>) => ({ type, summary, stats: Object.entries(stats).map(([name, value]) => ({ name, value })) });
  const record = {
    items: [
      item("total", "21-3-3", { wins: 21, losses: 3, otLosses: 3, streak: 5, avgPointsFor: 4.111111, avgPointsAgainst: 2.148148 }),
      item("home", "9-1-2", { wins: 9 }),
      item("road", "12-2-1", { wins: 12 }),
      item("lasttengames", "9-0-1", { wins: 9 }),
      item("vsdiv", "7-1-0", { wins: 7 }),
    ],
  };
  const r = parseRecord("icehockey_nhl", record)!;
  expect("NHL record", [r.wins, r.losses, r.otLosses, r.ties, r.homeRecord, r.awayRecord, r.last10Record, r.streak], [21, 3, 3, null, "9-1-2", "12-2-1", "9-0-1", "W5"]);
  const nfl = parseRecord("americanfootball_nfl", { items: [item("total", "1-10", { wins: 1, losses: 10, ties: 0, streak: -5 }), item("home", "0-5", {}), item("road", "1-5", {})] })!;
  expect("NFL record: ties kept, no last-ten split -> null (computed from lines), loss streak", [nfl.ties, nfl.otLosses, nfl.last10Record, nfl.streak], [0, null, null, "L5"]);
  expect("no total item -> null", parseRecord("basketball_nba", { items: [] }), null);

  const statsDoc = {
    splits: {
      categories: [
        { name: "offensive", stats: [{ name: "avgGoals", value: 4.111 }, { name: "avgShots", value: 33.56 }, { name: "powerPlayPct", value: 25 }] },
        { name: "defensive", stats: [{ name: "avgGoalsAgainst", value: 2.1111 }, { name: "avgShotsAgainst", value: 22.41 }, { name: "penaltyKillPct", value: 82.927 }] },
      ],
    },
  };
  expect("NHL stats: 6, in order, rounded, ESPN names", pickTeamStats("icehockey_nhl", statisticsValues(statsDoc), r.totalStats), [
    { key: "goalsPerGame", label: "Goals/G", value: 4.11, format: "dec2" },
    { key: "goalsAgainstPerGame", label: "Goals Against/G", value: 2.11, format: "dec2" },
    { key: "shotsPerGame", label: "Shots/G", value: 33.56, format: "dec1" },
    { key: "shotsAgainstPerGame", label: "Shots Against/G", value: 22.41, format: "dec1" },
    { key: "powerPlayPct", label: "PP%", value: 25, format: "pct" },
    { key: "penaltyKillPct", label: "PK%", value: 82.93, format: "pct" },
  ]);
  expect("a stat ESPN didn't return is left out, a record-sourced one is read from /record", pickTeamStats("basketball_nba", new Map(), recordStatValues(record.items[0])), [
    { key: "oppPointsPerGame", label: "Opp PPG", value: 2.15, format: "dec1" },
  ]);
  expect("every league has 6 stats", PRO_TEAM_LEAGUES.map((l) => TEAM_PROFILE_STATS[l.sportKey]?.length), [6, 6, 6, 6, 6]);
}

// ---- 6. last10Results: oldest -> newest letters, NHL OT/SO losses as "O" ----
{
  // Team "1" at home; 12 games, days 1..12 in shuffled order. Scores: margin per day.
  const margins = [2, -1, 3, -1, 1, -2, -1, 4, 0, 1, -1, 2]; // day n -> margins[n-1]
  const games = margins.map((m, i) => ({ ...g(i + 1, 3 + Math.max(m, 0), 3 - Math.min(m, 0), null, null), espnEventId: "e" + (i + 1) }));
  const shuffled = [...games].reverse();
  // Last 10 = days 3..12, oldest first: 3:W 4:L(-1) 5:W 6:L(-2) 7:L(-1) 8:W 9:T 10:W 11:L(-1) 12:W
  expect("no OT check -> plain W/L/T", lastTenResults("1", shuffled), "WLWLLWTWLW");
  const ot = new Set(["e4", "e11", "e6"]); // e6 is a two-goal loss: never "O"
  expect("one-goal losses that went to OT -> O", lastTenResults("1", shuffled, (x) => ot.has(x.espnEventId!)), "WOWLLWTWOW");
  expect("only last-10 one-goal losses need a check", lastTenOneGoalLosses("1", shuffled).map((x) => x.espnEventId).sort(), ["e11", "e4", "e7"]);
  expect("away side reads the same game flipped", lastTenResults("2", [g(1, 2, 3, null, null)]), "W");
  expect("no games -> empty", lastTenResults("1", []), "");
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
