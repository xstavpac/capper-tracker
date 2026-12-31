// More college school names the importer did not know, from this month's GAME_UNMATCHED import lines (2026-12-01 to
// 2026-12-29, college lines only). Each line below named a Division I school in a spelling that matched no key, or
// matched the wrong school:
//   - "cbb Seattle Redhawks +27.5" (2026-12-29): ESPN's school is "Seattle U". Bare "Seattle" stays the pro city.
//   - "cbb North Carolina State Wolfpack +10" (2026-12-29), "cbb North Carolina State ML" (2026-12-15, four times),
//     "ncaaf North Carolina State +6" (2026-12-06): ESPN's school is "NC State".
//   - "cbb Gardner-Webb Bulldogs +30.5": ESPN's mascot is "Runnin' Bulldogs".
//   - "cbb Alabama-Birmingham Blazers -2.5": ESPN's school is "UAB".
//   - "cbb Wisconsin-Green Bay -1.5": read as two teams, Wisconsin and Green Bay.
//   - "cbb SE Missouri State Redhawks +23.5": read as Missouri State.
//   - "ncaaf Delaware Fightin' Blue Hens ML": ESPN's mascot is "Blue Hens".
//   - "NCAAB West Va -2.5": West Virginia.
//
// Pinned:
//   (a) each reported line -> its school, and the day rule picks that day's game (the two Dec 29 lines)
//   (b) the same spellings in football, through the NCAAF score feed's teams
//   (c) the names around them keep their meaning: "North Carolina" / "UNC" are the Tar Heels, "NC State" still
//       works, "Missouri State", "Wisconsin", "Alabama", "Virginia" are their own schools, "Seattle" alone is no
//       school, and the Seattle and Green Bay pro teams still read as pro teams
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/college-bot-school-names-dec29-acceptance-test.ts
import { parseCatalog, TEAM_NICKNAME_CANONICAL } from "@/lib/parse-catalog";
import { NCAAB_LISTED_TEAMS, withCollegeSchoolAliases } from "@/lib/college-teams";
import { buildFeedTeams, type FeedTeam } from "@/lib/feed-teams";
import { teamNameEndsWith } from "@/lib/team-name-match";
import { resolveTokenDayGameFromFeeds, type ScoreGame } from "@/server/data/odds";
import { easternDateKey } from "@/lib/dates";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

// The NCAAF score feed as getImportFeedTeams builds it, for two football games.
const FOOTBALL = withCollegeSchoolAliases(
  buildFeedTeams("NCAAF", [
    { homeTeam: "NC State Wolfpack", awayTeam: "Wake Forest Demon Deacons", homeLocation: "NC State", awayLocation: "Wake Forest", homeShortName: "NC State", awayShortName: "Wake Forest" },
    { homeTeam: "Delaware Blue Hens", awayTeam: "Ohio Bobcats", homeLocation: "Delaware", awayLocation: "Ohio", homeShortName: "Delaware", awayShortName: "Ohio" },
  ])
);
const FEED: FeedTeam[] = [...FOOTBALL, ...NCAAB_LISTED_TEAMS];

function parsedTeams(line: string, feed: FeedTeam[] = FEED): { sport: string; teams: string[] } {
  const r = parseCatalog("Vinny\n" + line, ["Vinny"], undefined, feed);
  const p = r.picks[0];
  if (!p) return { sport: "", teams: [] };
  return { sport: p.sportName, teams: p.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n) };
}
const teamsOf = (line: string) => parsedTeams(line).teams;

const score = (id: string, home: string, away: string, commenceTime: string): ScoreGame => ({
  id,
  homeTeam: home,
  awayTeam: away,
  status: "preview",
  scores: null,
  commenceTime,
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
});
const matchesAll = (sportKey: string, nicknames: string[]) => (g: { homeTeam: string; awayTeam: string }) =>
  nicknames.length > 0 && nicknames.every((n) => teamNameEndsWith(g.homeTeam, n, sportKey) || teamNameEndsWith(g.awayTeam, n, sportKey));

function dayGame(sportKey: string, teams: string[], received: string, games: ScoreGame[]): string | null {
  const at = new Date(received);
  const day = { requestDay: easternDateKey(at), namedDay: null };
  return resolveTokenDayGameFromFeeds(games, [], matchesAll(sportKey, teams), at, null, day, [], sportKey).game?.id ?? null;
}

// Tonight's two games, plus North Carolina playing the same evening so "North Carolina State" can't drift to it.
const DEC29 = [
  score("401-sea", "Illinois Fighting Illini", "Seattle U Redhawks", "2026-12-30T01:00Z"),
  score("401-ncst", "Miami Hurricanes", "NC State Wolfpack", "2026-12-30T00:00Z"),
  score("401-unc", "North Carolina Tar Heels", "Duke Blue Devils", "2026-12-30T00:30Z"),
];

// ---- (a) the reported lines ----
{
  const sea = parsedTeams("cbb Seattle Redhawks +27.5 2u");
  expect("(a) Seattle Redhawks -> NCAAB Seattle U", sea, { sport: "NCAAB", teams: ["seattle u redhawks"] });
  expect("(a) ...tonight's game @ Illinois", dayGame("basketball_ncaab", sea.teams, "2026-12-29T17:02:00Z", DEC29), "401-sea");

  const ncst = parsedTeams("cbb North Carolina State Wolfpack +10 1u");
  expect("(a) North Carolina State Wolfpack -> NCAAB NC State", ncst, { sport: "NCAAB", teams: ["nc state wolfpack"] });
  expect("(a) ...tonight's game @ Miami, never North Carolina's", dayGame("basketball_ncaab", ncst.teams, "2026-12-29T17:02:00Z", DEC29), "401-ncst");

  expect("(a) North Carolina State ML (Dec 15)", teamsOf("cbb North Carolina State ML"), ["nc state wolfpack"]);
  expect("(a) North Carolina State -122 (Dec 15)", teamsOf("cbb North Carolina State -122"), ["nc state wolfpack"]);
  expect("(a) N.C. State", teamsOf("cbb N.C. State ML"), ["nc state wolfpack"]);
  expect("(a) Gardner-Webb Bulldogs", teamsOf("cbb Gardner-Webb Bulldogs +30.5 2u"), ["gardner-webb runnin' bulldogs"]);
  expect("(a) Alabama-Birmingham Blazers -> UAB", teamsOf("cbb Alabama-Birmingham Blazers -2.5"), ["uab blazers"]);
  expect("(a) Wisconsin-Green Bay -> one team, Green Bay", teamsOf("cbb Wisconsin-Green Bay -1.5 3u"), ["green bay phoenix"]);
  expect("(a) SE Missouri State Redhawks -> Southeast Missouri State", teamsOf("cbb SE Missouri State Redhawks +23.5"), ["southeast missouri state redhawks"]);
  expect("(a) West Va -> West Virginia", teamsOf("NCAAB West Va -2.5 -107"), ["west virginia mountaineers"]);
}

// ---- (b) football ----
expect("(b) ncaaf North Carolina State -> NCAAF NC State", parsedTeams("ncaaf North Carolina State +6"), { sport: "NCAAF", teams: ["nc state wolfpack"] });
{
  const del = parsedTeams("ncaaf Delaware Fightin' Blue Hens ML 1u");
  expect("(b) Delaware Fightin' Blue Hens -> NCAAF Delaware", del.sport, "NCAAF");
  expect("(b) ...one team, Delaware", del.teams.length === 1 && teamNameEndsWith("Delaware Blue Hens", del.teams[0], "americanfootball_ncaaf"), true);
}

// ---- (c) the names around them ----
expect("(c) North Carolina is the Tar Heels", teamsOf("cbb North Carolina -3"), ["north carolina tar heels"]);
expect("(c) UNC is the Tar Heels", teamsOf("cbb UNC -3"), ["north carolina tar heels"]);
expect("(c) NC State still reads", teamsOf("cbb NC State +10"), ["nc state wolfpack"]);
expect("(c) Seattle U still reads", teamsOf("cbb Seattle U +5"), ["seattle u redhawks"]);
expect("(c) Seattle alone is no school", teamsOf("cbb Seattle ML"), []);
expect("(c) Missouri State", teamsOf("cbb Missouri State +3"), ["missouri state bears"]);
expect("(c) Wisconsin", teamsOf("cbb Wisconsin -1.5"), ["wisconsin badgers"]);
expect("(c) Alabama", teamsOf("cbb Alabama -2.5"), ["alabama crimson tide"]);
expect("(c) Virginia", teamsOf("cbb Virginia -2"), ["virginia cavaliers"]);
expect("(c) Miami (OH) RedHawks", teamsOf("cbb Miami (OH) RedHawks +4"), ["miami (oh) redhawks"]);
expect("(c) Seattle Kraken stay NHL", parsedTeams("Seattle Kraken ML").sport, "NHL");
expect("(c) Seattle Seahawks stay NFL", parsedTeams("Seattle Seahawks -3").sport, "NFL");
expect("(c) Green Bay Packers stay NFL", parsedTeams("Green Bay Packers -3").sport, "NFL");

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
