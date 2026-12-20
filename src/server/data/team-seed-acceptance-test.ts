// Teams table, PR 1: the ESPN seed (team-seed.ts) and resolveTeam's matching (lib/team-identity.ts).
//   1. fetchLeagueTeams builds one row per team from ESPN core documents (served from a fixture of the real
//      2026-12-03 lists), with the default logo and the aliases the app's own tables give each team.
//   2. planTeamWrites is idempotent: a second seed of the same data writes nothing.
//   3. Every team name in production picks / game_results for the five leagues resolves, except the listed
//      non-team strings - which must NOT resolve.
//   4. Matching never crosses leagues and never guesses.
//
// No DB, no network (mockFetch). Run with:
//   npx tsx src/server/data/team-seed-acceptance-test.ts
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";
import { ESPN_PRO_TEAMS, espnTeamDoc } from "@/server/data/__fixtures__/espn-pro-teams";
import { TEAM_NAMES_IN_USE, EXPECTED_UNRESOLVED } from "@/server/data/__fixtures__/team-names-in-use";
import { fetchLeagueTeams, planTeamWrites, parseEspnTeam, type TeamSeedRow } from "@/server/data/team-seed";
import { PRO_TEAM_LEAGUES, buildTeamIndex, matchTeam, toTeamSportKey } from "@/lib/team-identity";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const SEASON: Record<string, number> = { icehockey_nhl: 2027, basketball_nba: 2027, americanfootball_nfl: 2026, baseball_mlb: 2026, basketball_wnba: 2026 };

async function main() {
  // ---- 1. Seed rows from ESPN ----
  const { unexpected, served } = mockFetch((url) => {
    if (url.hostname !== "sports.core.api.espn.com") return undefined;
    for (const league of PRO_TEAM_LEAGUES) {
      const base = `/v2/sports/${league.espnPath}`;
      const year = SEASON[league.sportKey];
      if (url.pathname === base) return { season: { year, type: { type: 2 } } };
      if (url.pathname === `${base}/seasons/${year}/teams`) {
        const ids = ESPN_PRO_TEAMS.filter((t) => t[0] === league.sportKey).map((t) => t[1]);
        return { count: ids.length, items: ids.map((id) => ({ $ref: `http://sports.core.api.espn.com${base}/seasons/${year}/teams/${id}?lang=en&region=us` })) };
      }
      const m = new RegExp(`^${base}/seasons/${year}/teams/(\\d+)$`).exec(url.pathname);
      if (m) {
        const row = ESPN_PRO_TEAMS.find((t) => t[0] === league.sportKey && t[1] === m[1]);
        return row ? espnTeamDoc(row) : new Response("{}", { status: 404 });
      }
    }
    return undefined;
  });

  const rows: TeamSeedRow[] = [];
  for (const league of PRO_TEAM_LEAGUES) rows.push(...(await fetchLeagueTeams(league)));
  expect("no request left the fixture", unexpected, []);
  expect("$ref URLs (http) are fetched over https", served.every((u) => u.protocol === "https:"), true);
  expect(
    "team counts per league",
    PRO_TEAM_LEAGUES.map((l) => [l.label, rows.filter((r) => r.sportKey === l.sportKey).length]),
    [["NHL", 32], ["NBA", 30], ["NFL", 32], ["MLB", 30], ["WNBA", 15]]
  );
  const canes = rows.find((r) => r.sportKey === "icehockey_nhl" && r.espnId === "7");
  expect("Carolina Hurricanes row", canes, {
    sportKey: "icehockey_nhl",
    espnId: "7",
    displayName: "Carolina Hurricanes",
    shortName: "Hurricanes",
    abbreviation: "CAR",
    slug: "carolina-hurricanes",
    logoUrl: "https://a.espncdn.com/i/teamlogos/nhl/500/car.png",
    aliases: [],
  });
  const aliasesOf = (sportKey: string, espnId: string) => rows.find((r) => r.sportKey === sportKey && r.espnId === espnId)?.aliases;
  expect("Canadiens: habs (PRO_TEAM_ALIASES)", aliasesOf("icehockey_nhl", "10"), ["habs"]);
  expect("Lightning: tbl", aliasesOf("icehockey_nhl", "20"), ["tbl"]);
  // "nyr" maps to the full name "new york rangers", but it IS the team's ESPN abbreviation, so it is matched
  // directly and not repeated as an alias (checked under 4).
  expect("Rangers (NHL): nyr is its abbreviation, not an alias", aliasesOf("icehockey_nhl", "13"), []);
  expect("Utah Mammoth: former name", aliasesOf("icehockey_nhl", "129764"), ["Utah Hockey Club"]);
  expect("LA Clippers: the Odds API spelling + clips", aliasesOf("basketball_nba", "12"), ["clips", "Los Angeles Clippers"]);
  expect("Athletics: former name", aliasesOf("baseball_mlb", "11"), ["Oakland Athletics"]);
  expect("Tigers: tigs (canonical 'detroit tigers')", aliasesOf("baseball_mlb", "6"), ["tigs"]);
  expect("Eagles: philly eagles + iggles", aliasesOf("americanfootball_nfl", "21"), ["iggles", "philly eagles"]);
  expect("no NHL team picks up 'yotes' (no current Coyotes)", rows.some((r) => r.aliases.includes("yotes")), false);
  expect("the NCAAF row 'red wolves' lands on no pro team", rows.some((r) => r.aliases.includes("red wolves")), false);
  expect("slugs unique per league", new Set(rows.map((r) => r.sportKey + r.slug)).size, rows.length);
  expect("an all-star entry is not a team", parseEspnTeam("basketball_nba", { ...espnTeamDoc(ESPN_PRO_TEAMS[40]), isAllStar: true }), null);
  expect("a document with no slug is not a team", parseEspnTeam("basketball_nba", { ...espnTeamDoc(ESPN_PRO_TEAMS[40]), slug: "" }), null);

  // ---- 2. Idempotent writes ----
  const existing = rows.map((r, i) => ({ ...r, id: "t" + i }));
  const again = planTeamWrites(existing, rows);
  expect("re-seeding the same data writes nothing", [again.create.length, again.update.length, again.unchanged], [0, 0, rows.length]);
  const relogo = rows.map((r) => (r.espnId === "7" && r.sportKey === "icehockey_nhl" ? { ...r, logoUrl: "https://a.espncdn.com/i/teamlogos/nhl/500/car2.png" } : r));
  const one = planTeamWrites(existing, relogo);
  expect("a changed logo updates exactly that row, by id", [one.create.length, one.update.map((u) => u.id)], [0, ["t6"]]);
  const fresh = planTeamWrites([], rows);
  expect("an empty table creates every row", fresh.create.length, rows.length);

  // ---- 3. Every name in use resolves (or is a known non-team) ----
  const index = buildTeamIndex(rows);
  const misses: Record<string, string[]> = {};
  for (const [league, names] of Object.entries(TEAM_NAMES_IN_USE)) {
    const miss = names.filter((n) => matchTeam(index, league, n) === null);
    if (miss.length) misses[league] = miss;
  }
  expect("unresolved names are exactly the known non-team strings", misses, EXPECTED_UNRESOLVED);
  const resolvedCount = Object.entries(TEAM_NAMES_IN_USE).reduce((a, [l, ns]) => a + ns.filter((n) => matchTeam(index, l, n)).length, 0);
  console.log(`  (${resolvedCount} of ${Object.values(TEAM_NAMES_IN_USE).flat().length} names resolve)`);

  // ---- 4. Matching rules ----
  const name = (league: string, n: string) => matchTeam(index, league, n)?.displayName ?? null;
  expect("label and sportKey both work", [name("NHL", "Carolina Hurricanes"), name("icehockey_nhl", "Carolina Hurricanes")], ["Carolina Hurricanes", "Carolina Hurricanes"]);
  expect("St Louis without the period, accents folded", [name("NHL", "St Louis Blues"), name("NHL", "Montréal Canadiens")], ["St. Louis Blues", "Montreal Canadiens"]);
  expect("nickname-only, any case, trailing space", [name("MLB", "WHITE SOX "), name("MLB", "giants")], ["Chicago White Sox", "San Francisco Giants"]);
  expect("same nickname, different leagues", [name("NHL", "Kings"), name("NBA", "Kings"), name("NFL", "Panthers"), name("NHL", "Panthers"), name("NFL", "Giants")], [
    "Los Angeles Kings",
    "Sacramento Kings",
    "Carolina Panthers",
    "Florida Panthers",
    "New York Giants",
  ]);
  expect("abbreviation", [name("NHL", "CAR"), name("NBA", "okc"), name("NBA", "UTAH"), name("NHL", "nyr")], [
    "Carolina Hurricanes",
    "Oklahoma City Thunder",
    "Utah Jazz",
    "New York Rangers",
  ]);
  expect("aliases", [name("NBA", "Los Angeles Clippers"), name("NHL", "habs"), name("MLB", "Oakland Athletics"), name("NHL", "Utah Hockey Club")], [
    "LA Clippers",
    "Montreal Canadiens",
    "Athletics",
    "Utah Mammoth",
  ]);
  expect("a pro name never resolves in a college league; KBO has no teams rows", [name("NCAAF", "Carolina Panthers"), toTeamSportKey("baseball_kbo")], [null, null]);
  expect("blank input", [name("NHL", ""), name("NHL", "   ")], [null, null]);
  // Abbreviation collisions within a league (two teams, same tier) resolve to nothing rather than to a guess.
  const clash = buildTeamIndex([
    { sportKey: "icehockey_nhl", displayName: "A Team", shortName: "Alphas", abbreviation: "X", aliases: [] },
    { sportKey: "icehockey_nhl", displayName: "B Team", shortName: "Betas", abbreviation: "X", aliases: [] },
  ]);
  expect("a key two teams share at the same tier is ambiguous", matchTeam(clash, "NHL", "x"), null);
  // A full name beats someone else's nickname/abbreviation.
  const tiered = buildTeamIndex([
    { sportKey: "icehockey_nhl", displayName: "Kings", shortName: "Kings", abbreviation: "K", aliases: [] },
    { sportKey: "icehockey_nhl", displayName: "LA Kings", shortName: "Kings", abbreviation: "LAK", aliases: [] },
  ]);
  expect("a displayName wins over another team's shortName", matchTeam(tiered, "NHL", "Kings")?.displayName, "Kings");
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
