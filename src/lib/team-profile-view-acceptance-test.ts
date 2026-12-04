// Team profile modal view-model (lib/team-profile-view.ts): records, rates with pushes left out, the
// sparse-sample "—", bar tones, the Favorite/Underdog rows hidden at 0 games, stat formats, and the insights.
//
// No DB, no network. Run with:
//   npx tsx src/lib/team-profile-view-acceptance-test.ts
import { buildTeamProfileView, formatStat, rate, spreadName, toneOf, type TeamProfileData } from "@/lib/team-profile-view";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const carolina: TeamProfileData = {
  sportKey: "icehockey_nhl",
  slug: "carolina-hurricanes",
  displayName: "Carolina Hurricanes",
  abbreviation: "CAR",
  logoUrl: "https://a.espncdn.com/i/teamlogos/nhl/500/car.png",
  seasonLabel: "2026-27 Regular Season",
  wins: 18, losses: 9, otLosses: 3, ties: null,
  homeRecord: "12-3-1", awayRecord: "6-6-2", last10Record: "7-3-0", last10Results: "WWLWWOWWWL", streak: "W3",
  atsW: 17, atsL: 13, atsP: 0,
  atsHomeW: 10, atsHomeL: 6, atsHomeP: 0,
  atsAwayW: 7, atsAwayL: 7, atsAwayP: 0,
  atsLast10W: 6, atsLast10L: 4, atsLast10P: 0,
  ouO: 16, ouU: 14, ouP: 0,
  ouHomeO: 9, ouHomeU: 7, ouHomeP: 0,
  ouAwayO: 7, ouAwayU: 7, ouAwayP: 0,
  ouLast10O: 6, ouLast10U: 4, ouLast10P: 0,
  mlFavW: 14, mlFavL: 7, mlDogW: 4, mlDogL: 5,
  stats: [
    { key: "goalsPerGame", label: "Goals/G", value: 3.42, format: "dec2" },
    { key: "shotsPerGame", label: "Shots/G", value: 31.8, format: "dec1" },
    { key: "powerPlayPct", label: "PP%", value: 25.4, format: "pct" },
  ],
};

// ---- 1. Basics ----
expect("rate excludes pushes; under 5 decided -> null", [rate(17, 13), rate(3, 1), rate(4, 1), rate(0, 0)], [57, null, 80, null]);
expect("tones: green at 50% and up, red below (no blue)", [toneOf(55), toneOf(50), toneOf(49), toneOf(20)], ["green", "green", "red", "red"]);
expect("spread names", ["icehockey_nhl", "baseball_mlb", "basketball_nba", "americanfootball_nfl"].map((k) => spreadName(k).long), ["Puck Line", "Run Line", "ATS", "ATS"]);
expect("stat formats", [formatStat(3.4, "dec2"), formatStat(31.84, "dec1"), formatStat(25, "pct"), formatStat(0.235, "avg"), formatStat(3, "signed"), formatStat(-2, "signed"), formatStat(0, "signed")], ["3.40", "31.8", "25.0%", ".235", "+3", "−2", "0"]);

// ---- 2. Carolina (NHL) ----
{
  const v = buildTeamProfileView(carolina);
  expect("header", [v.subtitle, v.record, v.winPct, v.coverPct, v.overPct, v.spreadLong], ["NHL · 2026-27 Regular Season", "18–9–3", 60, 57, 53, "Puck Line"]);
  expect("home card: OTL counts as a loss", v.home, { record: "12–3–1", winPct: 75, coverPct: 63, overPct: 56 });
  expect("away card", v.away, { record: "6–6–2", winPct: 43, coverPct: 50, overPct: 50 });
  expect(
    "betting rows",
    v.betting.map((r) => [r.label, r.record, r.pct]),
    [
      ["Moneyline", "18–12", 60],
      ["Puck Line", "17–13", 57],
      ["Game Over", "16–14", 53],
      ["Game Under", "14–16", 47],
      ["Favorite ML", "14–7", 67],
      ["Underdog ML", "4–5", 44],
    ]
  );
  expect("stats formatted", v.stats.map((s) => s.value), ["3.42", "31.8", "25.4%"]);
  expect("recent", v.recent, { last10: "7–3–0", last10Spread: "6–4", last10Totals: "6 Over • 4 Under", streak: "W3", results: ["W", "W", "L", "W", "W", "O", "W", "W", "W", "L"] });
  expect("insights", v.insights, [
    { text: "Strong at home with a 75% win rate (12–3–1).", tone: "up" },
    { text: "Covers the puck line in 57% of games (17–13).", tone: "up" },
    { text: "Totals split close to even: 53% overs (16–14 O/U).", tone: "neutral" },
  ]);
}

// ---- 3. Sparse / NFL with ties and pushes / empty buckets ----
{
  const nfl: TeamProfileData = {
    ...carolina,
    sportKey: "americanfootball_nfl",
    wins: 2, losses: 1, otLosses: null, ties: 1,
    homeRecord: "1-1", awayRecord: "1-0-1", last10Record: "2-1-1", last10Results: null, streak: null,
    atsW: 2, atsL: 1, atsP: 1, atsHomeW: 1, atsHomeL: 1, atsHomeP: 0, atsAwayW: 1, atsAwayL: 0, atsAwayP: 1,
    atsLast10W: 2, atsLast10L: 1, atsLast10P: 1,
    ouO: 1, ouU: 2, ouP: 1, ouLast10O: 1, ouLast10U: 2, ouLast10P: 1,
    mlFavW: 2, mlFavL: 0, mlDogW: 0, mlDogL: 0,
    stats: [],
  };
  const v = buildTeamProfileView(nfl);
  expect("NFL record keeps ties", v.record, "2–1–1");
  expect("under 5 decided -> null rates everywhere", [v.winPct, v.coverPct, v.overPct, v.home.winPct, v.away.coverPct], [null, null, null, null, null]);
  expect("spread record keeps pushes", v.coverRecord, "2–1–1");
  expect("underdog row hidden at 0 games", v.betting.map((r) => r.key), ["ml", "spread", "over", "under", "fav"]);
  expect("last-10 totals list a push", v.recent.last10Totals, "1 Over • 2 Under • 1 Push");
  expect("no results / no insights on a tiny sample", [v.recent.results, v.insights], [[], []]);
}

// ---- 4. Insight variants ----
{
  const road = buildTeamProfileView({ ...carolina, homeRecord: "4-6-0", awayRecord: "10-2-1", atsW: 8, atsL: 14, ouO: 9, ouU: 17, streak: "L5" });
  expect("road-heavy, poor cover, under lean", road.insights, [
    { text: "Better on the road with a 77% win rate (10–2–1).", tone: "up" },
    { text: "Covers the puck line in only 36% of games (8–14).", tone: "down" },
    { text: "Leans Under: 65% of decided totals went under (9–17 O/U).", tone: "neutral" },
  ]);
  const even = buildTeamProfileView({ ...carolina, sportKey: "basketball_nba", otLosses: null, homeRecord: "8-7", awayRecord: "8-7", wins: 16, losses: 14, ouO: 3, ouU: 1, streak: "W6" });
  expect("no split, no O/U sample -> cover + streak", even.insights, [
    { text: "Covers the spread in 57% of games (17–13).", tone: "up" },
    { text: "On a 6-game win streak.", tone: "up" },
  ]);
  // The Utah case from the bug report: a losing team's insights are never marked as good.
  const losing = buildTeamProfileView({ ...carolina, sportKey: "basketball_nba", otLosses: null, wins: 4, losses: 16, homeRecord: "2-10", awayRecord: "2-6", atsW: 8, atsL: 12, ouO: 10, ouU: 10, streak: "L5" });
  expect("losing team: struggling + poor cover are down", losing.insights.map((i) => i.tone), ["down", "down", "neutral"]);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL CHECKS PASSED");
