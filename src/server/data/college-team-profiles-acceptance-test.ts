// College team profiles, PR 1: NCAAF and NCAAB in the teams seed, the lines step's day listing, the profiles
// step's fallbacks, and name matching.
//   1. fetchLeagueTeams builds the college leagues from ESPN's group team lists (NCAAF = FBS 80 + FCS 81,
//      NCAAB = Division I 50), one row per program even when it is listed in two groups.
//   2. College names as picks and the Odds API spell them resolve within their own league, including the NCAAB
//      "St" / "State" fold and apostrophe-free spellings; non-Division I names and other leagues don't.
//   3. listCollegeEventIds reads the site scoreboard once per group, with no `limit`, merges the groups and
//      drops games whose two sides aren't both seeded teams.
//   4. A college record without home / road splits gets them from the lines; homeAwayStraightUp's math.
//
// No DB, no network (mockFetch). The team list is the committed ESPN snapshot (college-teams.generated.ts).
// Run with:  npx tsx src/server/data/college-team-profiles-acceptance-test.ts
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";
import { NCAAB_D1_TEAMS } from "@/lib/generated/college-teams.generated";
import { fetchLeagueTeams, type TeamSeedRow } from "@/server/data/team-seed";
import { createLimiter, listCollegeEventIds } from "@/server/data/team-lines";
import { parseRecord } from "@/server/data/team-profiles";
import { homeAwayStraightUp, type LineGame } from "@/lib/team-betting-records";
import { COLLEGE_TEAM_LEAGUES, TEAM_LEAGUES, buildTeamIndex, matchTeam, toTeamSportKey } from "@/lib/team-identity";
import { TEAM_PROFILE_STATS, pickTeamStats } from "@/lib/team-profile-stats";
import { leagueLabel } from "@/lib/team-profile-view";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const SEASON: Record<string, number> = { americanfootball_ncaaf: 2026, basketball_ncaab: 2027 };
const slugOf = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const GROUP_IDS: Record<string, string[]> = {
  "basketball_ncaab:50": NCAAB_D1_TEAMS.map((t) => t.id),
  "americanfootball_ncaaf:80": NCAAB_D1_TEAMS.filter((t) => t.football === "FBS").map((t) => t.id),
  "americanfootball_ncaaf:81": NCAAB_D1_TEAMS.filter((t) => t.football === "FCS").map((t) => t.id),
};

async function main() {
  // ---- 1. Seed rows from the group lists ----
  const { unexpected, served } = mockFetch((url) => {
    if (url.hostname !== "sports.core.api.espn.com") return undefined;
    for (const league of COLLEGE_TEAM_LEAGUES) {
      const base = `/v2/sports/${league.espnPath}`;
      const year = SEASON[league.sportKey];
      if (url.pathname === base) return { season: { year } };
      const g = new RegExp(`^${base}/seasons/${year}/types/2/groups/(\\d+)/teams$`).exec(url.pathname);
      if (g) {
        // FCS also lists one FBS program (a team in transition): it must come out once.
        const ids = [...(GROUP_IDS[`${league.sportKey}:${g[1]}`] ?? []), ...(g[1] === "81" ? [GROUP_IDS["americanfootball_ncaaf:80"][0]] : [])];
        const count = ids.length;
        return { count, pageCount: 1, items: ids.map((id) => ({ $ref: `http://sports.core.api.espn.com${base}/seasons/${year}/teams/${id}?lang=en&region=us` })) };
      }
      const m = new RegExp(`^${base}/seasons/${year}/teams/(\\d+)$`).exec(url.pathname);
      if (m) {
        const t = NCAAB_D1_TEAMS.find((x) => x.id === m[1]);
        if (!t) return new Response("{}", { status: 404 });
        return {
          id: t.id,
          slug: slugOf(t.name),
          displayName: t.name,
          shortDisplayName: t.short,
          abbreviation: t.abbreviation,
          isActive: true,
          logos: [{ href: `https://a.espncdn.com/i/teamlogos/ncaa/500/${t.id}.png`, rel: ["full", "default"] }],
        };
      }
    }
    return undefined;
  });
  const rows: TeamSeedRow[] = [];
  for (const league of COLLEGE_TEAM_LEAGUES) rows.push(...(await fetchLeagueTeams(league)));
  expect("no request left the fixture", unexpected, []);
  expect("group lists are read per group, regular season", served.filter((u) => u.pathname.includes("/groups/")).map((u) => u.pathname.split("/groups/")[1]), ["80/teams", "81/teams", "50/teams"]);
  const fbs = GROUP_IDS["americanfootball_ncaaf:80"].length;
  const fcs = GROUP_IDS["americanfootball_ncaaf:81"].length;
  expect(
    "one row per program (the FBS team FCS also lists comes out once)",
    [rows.filter((r) => r.sportKey === "americanfootball_ncaaf").length, rows.filter((r) => r.sportKey === "basketball_ncaab").length],
    [fbs + fcs, NCAAB_D1_TEAMS.length]
  );
  expect("over each league's floor", COLLEGE_TEAM_LEAGUES.map((l) => rows.filter((r) => r.sportKey === l.sportKey).length >= (l.college?.teamCountFloor ?? 0)), [true, true]);
  const bama = rows.find((r) => r.sportKey === "basketball_ncaab" && r.espnId === "333");
  expect("Alabama (NCAAB) row", [bama?.displayName, bama?.shortName, bama?.slug], ["Alabama Crimson Tide", "Alabama", "alabama-crimson-tide"]);
  expect(
    "NCAAB rows carry the Odds API spelling as an alias",
    rows.find((r) => r.sportKey === "basketball_ncaab" && r.displayName === "App State Mountaineers")?.aliases,
    ["Appalachian St Mountaineers"]
  );
  expect(
    "NCAAF rows carry their cross-source alias",
    rows.find((r) => r.sportKey === "americanfootball_ncaaf" && r.displayName === "Southern Miss Golden Eagles")?.aliases.includes("Southern Mississippi Golden Eagles"),
    true
  );
  expect("slugs unique per league", new Set(rows.map((r) => r.sportKey + r.slug)).size, rows.length);

  // A group answer short of its own count is partial: the league throws (and the seed skips it whole).
  mockFetch((url) => {
    if (url.pathname.endsWith("/mens-college-basketball")) return { season: { year: 2027 } };
    if (url.pathname.includes("/groups/50/teams")) return { count: 362, pageCount: 1, items: [{ $ref: "http://x/teams/333" }] };
    return undefined;
  });
  const ncaab = COLLEGE_TEAM_LEAGUES.find((l) => l.sportKey === "basketball_ncaab")!;
  expect("a short group list throws", await fetchLeagueTeams(ncaab).then(() => "ok", (e: Error) => e.message.includes("partial")), true);

  // ---- 2. Matching ----
  expect("college leagues are team leagues, after the pro ones", [toTeamSportKey("NCAAF"), toTeamSportKey("ncaab"), TEAM_LEAGUES.slice(-2).map((l) => l.label)], [
    "americanfootball_ncaaf",
    "basketball_ncaab",
    ["NCAAF", "NCAAB"],
  ]);
  const index = buildTeamIndex(rows);
  const name = (league: string, n: string) => matchTeam(index, league, n)?.displayName ?? null;
  // Spelled as picks store them (read-only SQL, 2026-12-20), plus Odds API spellings.
  const NCAAB_NAMES: [string, string][] = [
    ["Tennessee Volunteers", "Tennessee Volunteers"],
    ["UConn Huskies", "UConn Huskies"],
    ["St. John's Red Storm", "St. John's Red Storm"],
    ["Saint Mary's Gaels", "Saint Mary's Gaels"],
    ["Miami (OH) RedHawks", "Miami (OH) RedHawks"],
    ["Hawai'i Rainbow Warriors", "Hawai'i Rainbow Warriors"],
    ["Hawaii Rainbow Warriors", "Hawai'i Rainbow Warriors"],
    ["San José State Spartans", "San José State Spartans"],
    ["Norfolk St Spartans", "Norfolk State Spartans"],
    ["Murray St Racers", "Murray State Racers"],
    ["Cleveland St Vikings", "Cleveland State Vikings"],
    ["Appalachian St Mountaineers", "App State Mountaineers"],
    ["Mount St. Mary's Mountaineers", "Mount St. Mary's Mountaineers"],
    ["Texas A&M-Corpus Christi Islanders", "Texas A&M-Corpus Christi Islanders"],
    ["Gardner-Webb Runnin' Bulldogs", "Gardner-Webb Runnin' Bulldogs"],
    ["Seattle U Redhawks", "Seattle U Redhawks"],
  ];
  expect("NCAAB names resolve", NCAAB_NAMES.map(([n]) => name("NCAAB", n)), NCAAB_NAMES.map(([, d]) => d));
  expect("'Michigan' never meets 'Michigan State'", [name("NCAAB", "Michigan Wolverines"), name("NCAAB", "Michigan State Spartans")], ["Michigan Wolverines", "Michigan State Spartans"]);
  const NCAAF_NAMES: [string, string][] = [
    ["Texas Longhorns", "Texas Longhorns"],
    ["BYU Cougars", "BYU Cougars"],
    ["Southern Mississippi Golden Eagles", "Southern Miss Golden Eagles"],
    ["McNeese State Cowboys", "McNeese Cowboys"],
    ["Appalachian State Mountaineers", "App State Mountaineers"],
    ["San Jose State Spartans", "San José State Spartans"],
    ["Louisiana Ragin Cajuns", "Louisiana Ragin' Cajuns"],
    ["North Dakota State Bison", "North Dakota State Bison"],
  ];
  expect("NCAAF names resolve", NCAAF_NAMES.map(([n]) => name("NCAAF", n)), NCAAF_NAMES.map(([, d]) => d));
  expect("non-Division I schools stay unresolved", [name("NCAAB", "Grace Christian Tigers"), name("NCAAB", "Johnson C. Smith Golden Bulls")], [null, null]);
  expect("NCAAF's 'State' is not folded (only NCAAB's is)", name("NCAAF", "Norfolk St Spartans"), null);
  expect("a basketball-only program has no NCAAF row", name("NCAAF", "Gonzaga Bulldogs"), null);
  expect("college never crosses into a pro league", [name("NBA", "Duke Blue Devils"), name("NCAAB", "Miami Heat")], [null, null]);
  expect("same school, two leagues, two rows", [matchTeam(index, "NCAAF", "Alabama Crimson Tide")?.sportKey, matchTeam(index, "NCAAB", "Alabama Crimson Tide")?.sportKey], [
    "americanfootball_ncaaf",
    "basketball_ncaab",
  ]);

  // ---- 3. Day listing ----
  const teamIds = new Set(rows.filter((r) => r.sportKey === "americanfootball_ncaaf").map((r) => r.espnId));
  const ev = (id: string, home: string, away: string) => ({ id, competitions: [{ competitors: [{ id: home, homeAway: "home", team: { id: home } }, { id: away, homeAway: "away", team: { id: away } }] }] });
  const [fbsA, fbsB] = GROUP_IDS["americanfootball_ncaaf:80"];
  const [fcsA] = GROUP_IDS["americanfootball_ncaaf:81"];
  const scoreboardUrls: string[] = [];
  const day = mockFetch((url) => {
    if (url.hostname !== "site.api.espn.com") return undefined;
    scoreboardUrls.push(url.pathname + url.search);
    const g = url.searchParams.get("groups");
    if (g === "80") return { events: [ev("1", fbsA, fbsB), ev("2", fbsB, fcsA)] };
    if (g === "81") return { events: [ev("2", fbsB, fcsA), ev("3", fcsA, "99999")] }; // 3: an FCS team vs a Division II school
    return { events: [] };
  });
  const ncaaf = COLLEGE_TEAM_LEAGUES.find((l) => l.sportKey === "americanfootball_ncaaf")!;
  const ids = await listCollegeEventIds(ncaaf, "2026-11-28", createLimiter(8), teamIds);
  expect("events merged across groups, the non-team game dropped", ids, ["1", "2"]);
  expect("one scoreboard read per group, no limit", [day.unexpected, scoreboardUrls], [
    [],
    ["/apis/site/v2/sports/football/college-football/scoreboard?dates=20261128&groups=80", "/apis/site/v2/sports/football/college-football/scoreboard?dates=20261128&groups=81"],
  ]);
  expect("without a team list nothing is dropped", await listCollegeEventIds(ncaaf, "2026-11-28", createLimiter(8)), ["1", "2", "3"]);

  // ---- 4. Profiles ----
  const item = (type: string, summary: string, stats: Record<string, number>) => ({ type, summary, stats: Object.entries(stats).map(([name, value]) => ({ name, value })) });
  const rec = parseRecord("basketball_ncaab", { items: [item("total", "9-2", { wins: 9, losses: 2, streak: 3 })] })!;
  expect("a total-only college record leaves the splits to the lines", [rec.wins, rec.losses, rec.homeRecord, rec.awayRecord, rec.last10Record, rec.streak, rec.ties], [9, 2, null, null, null, "W3", null]);
  const away = parseRecord("basketball_ncaab", { items: [item("total", "9-2", { wins: 9, losses: 2 }), item("home", "6-0", {}), item("away", "3-2", {})] })!;
  expect("an 'away' item is read where there is no 'road' one", [away.homeRecord, away.awayRecord], ["6-0", "3-2"]);
  const g = (home: string, away: string, hs: number, as: number): LineGame => ({ gameDate: new Date(), homeEspnId: home, awayEspnId: away, homeScore: hs, awayScore: as, closeSpreadHome: null, closeTotal: null, closeMlHome: null, closeMlAway: null });
  const games = [g("A", "B", 70, 60), g("A", "C", 50, 60), g("B", "A", 80, 81), g("C", "A", 90, 70), g("C", "B", 1, 0)];
  expect("homeAwayStraightUp", [homeAwayStraightUp("A", games, true), homeAwayStraightUp("A", games, false), homeAwayStraightUp("Z", games, true)], ["1-1", "1-1", "0-0"]);
  const ncaabStats = pickTeamStats("basketball_ncaab", new Map([["offensive.threePointFieldGoalPct", 34.56], ["offensive.avgPoints", 80.1]]), new Map());
  expect("NCAAB 3P% is read from threePointFieldGoalPct", ncaabStats.map((s) => [s.key, s.value]), [["pointsPerGame", 80.1], ["threePointPct", 34.56]]);
  const both = pickTeamStats("basketball_ncaab", new Map([["offensive.threePointPct", 30], ["offensive.threePointFieldGoalPct", 40]]), new Map());
  expect("the main name wins when both are there", both.map((s) => s.value), [30]);
  expect("college leagues have 6 stats and a label", COLLEGE_TEAM_LEAGUES.map((l) => [TEAM_PROFILE_STATS[l.sportKey]?.length, leagueLabel(l.sportKey)]), [
    [6, "NCAAF"],
    [6, "NCAAB"],
  ]);
}

main().then(
  () => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nALL CHECKS PASSED");
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
