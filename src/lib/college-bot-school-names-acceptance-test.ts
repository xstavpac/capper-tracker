// College school names as the Telegram bot's model writes them (2026-12-18). Four lines came back GAME_UNMATCHED
// though each team had a game that day: the bot's prompt asks for the team's "FULL name", so the model wrote a
// school's formal name or formal mascot, which the matcher did not know.
//   - "cbb Grand Canyon Antelopes +10.5": ESPN's mascot is "Lopes" (the Odds API's is "Antelopes"), so the school
//     "Grand Canyon" was followed by a word that is not a bet word and did not stand alone. Game: Grand Canyon Lopes
//     @ Florida Gators, 2026-12-18T23:00Z.
//   - "ncaaf Brigham Young Cougars +1.5" (twice): ESPN's school is "BYU", and "Brigham Young" was no key. Game:
//     Indiana Hoosiers @ BYU Cougars, 2026-12-19T01:00Z.
//   - "cbb UNC Charlotte ML": "UNC" read as North Carolina and "Charlotte" as a second team, so the line looked for a
//     North Carolina vs Charlotte game. Game: Charlotte 49ers @ UIC Flames, 2026-12-18T17:00Z.
//
// Pinned:
//   (a) each reported line -> its school, and the day rule picks that day's game
//   (b) a school's other spelling followed by its own mascot reads as the full name ("UNC Charlotte 49ers")
//   (c) the short forms still read as before ("Grand Canyon", "BYU", "Charlotte", "UNC" = North Carolina)
//   (d) a school followed by ANOTHER school's mascot still does not stand ("BYU Lopes" names nobody)
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/college-bot-school-names-acceptance-test.ts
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

// The NCAAF score feed as getImportFeedTeams builds it, for the one game BYU plays that night.
const FOOTBALL = withCollegeSchoolAliases(
  buildFeedTeams("NCAAF", [{ homeTeam: "BYU Cougars", awayTeam: "Indiana Hoosiers", homeLocation: "BYU", awayLocation: "Indiana", homeShortName: "BYU", awayShortName: "Indiana" }])
);
const FEED: FeedTeam[] = [...FOOTBALL, ...NCAAB_LISTED_TEAMS];

function parsedTeams(line: string): { sport: string; teams: string[] } {
  const r = parseCatalog("Vinny\n" + line, ["Vinny"], undefined, FEED);
  const p = r.picks[0];
  if (!p) return { sport: "", teams: [] };
  return { sport: p.sportName, teams: p.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n) };
}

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

const NCAAB_DAY = [
  score("401925825", "UIC Flames", "Charlotte 49ers", "2026-12-18T17:00Z"),
  score("401911353", "Florida Gators", "Grand Canyon Lopes", "2026-12-18T23:00Z"),
  score("401-unc", "North Carolina Tar Heels", "Ohio State Buckeyes", "2026-12-20T20:00Z"),
];
const NCAAF_DAY = [score("401874295", "BYU Cougars", "Indiana Hoosiers", "2026-12-19T01:00Z")];

// ---- (a) the reported lines ----
{
  const gcu = parsedTeams("cbb Grand Canyon Antelopes +10.5 2u");
  expect("(a) Grand Canyon Antelopes -> NCAAB Grand Canyon", gcu, { sport: "NCAAB", teams: ["grand canyon lopes"] });
  expect("(a) ...today's game @ Florida", dayGame("basketball_ncaab", gcu.teams, "2026-12-18T16:56:01Z", NCAAB_DAY), "401911353");

  const byu = parsedTeams("ncaaf Brigham Young Cougars +1.5 1u");
  expect("(a) Brigham Young Cougars -> NCAAF BYU", byu.sport, "NCAAF");
  expect("(a) ...one team, BYU", byu.teams.length === 1 && teamNameEndsWith("BYU Cougars", byu.teams[0], "americanfootball_ncaaf"), true);
  expect("(a) ...tonight's game vs Indiana", dayGame("americanfootball_ncaaf", byu.teams, "2026-12-18T15:53:04Z", NCAAF_DAY), "401874295");
  expect("(a) without the stake too", parsedTeams("ncaaf Brigham Young Cougars +1.5").teams, byu.teams);

  const clt = parsedTeams("cbb UNC Charlotte ML 1u");
  expect("(a) UNC Charlotte -> one team, Charlotte", clt, { sport: "NCAAB", teams: ["charlotte 49ers"] });
  expect("(a) ...today's game @ UIC, never North Carolina's", dayGame("basketball_ncaab", clt.teams, "2026-12-18T15:48:29Z", NCAAB_DAY), "401925825");
}

// ---- (a2) 2026-12-19 ----
// "cbb Central Florida Knights +3" (ANDERSPICKS): ESPN's school is "UCF", and "Central Florida" was no key. Game: Virginia
// Tech @ UCF, 2026-12-19T21:30Z. "ncaaf Towson Tigers +6 (vs George Mason Patriots)" (Caruso): George Mason plays no
// football, so the line can only be basketball. Game: Towson @ George Mason, 2026-12-19T20:30Z.
{
  const DEC19 = [
    score("401-ucf", "UCF Knights", "Virginia Tech Hokies", "2026-12-19T21:30Z"),
    score("401920081", "George Mason Patriots", "Towson Tigers", "2026-12-19T20:30Z"),
  ];
  const ucf = parsedTeams("cbb Central Florida Knights +3 2u");
  expect("(a2) Central Florida Knights -> NCAAB UCF", ucf, { sport: "NCAAB", teams: ["ucf knights"] });
  expect("(a2) ...that day's game vs Virginia Tech", dayGame("basketball_ncaab", ucf.teams, "2026-12-19T15:47:17Z", DEC19), "401-ucf");
  expect("(a2) Central Florida in football reads UCF too", parsedTeams("ncaaf Central Florida Knights +3").teams, ["ucf knights"]);
  const towson = parsedTeams("ncaaf Towson Tigers +6 (vs George Mason Patriots)");
  expect("(a2) ncaaf Towson vs George Mason -> NCAAB (George Mason plays no football)", towson.sport, "NCAAB");
  expect("(a2) ...Towson @ George Mason", dayGame("basketball_ncaab", towson.teams, "2026-12-19T15:52:53Z", DEC19), "401920081");
  expect("(a2) an ncaaf line on two football schools keeps its code", parsedTeams("ncaaf BYU Cougars +1.5 (vs Indiana Hoosiers)").sport, "NCAAF");
}

// ---- (b) another spelling + the school's own mascot ----
expect("(b) UNC Charlotte 49ers", parsedTeams("cbb UNC Charlotte 49ers +3").teams, ["charlotte 49ers"]);
expect("(b) Brigham Young Cougars in basketball", parsedTeams("cbb Brigham Young Cougars -4").teams, ["byu cougars"]);
expect("(b) Brigham Young alone", parsedTeams("cbb Brigham Young -4").teams, ["byu cougars"]);
expect("(b) GCU Lopes", parsedTeams("cbb GCU Lopes ML").teams, ["grand canyon lopes"]);

// ---- (c) the forms that already worked ----
expect("(c) Grand Canyon", parsedTeams("cbb Grand Canyon +10.5").teams, ["grand canyon lopes"]);
expect("(c) Grand Canyon Lopes", parsedTeams("cbb Grand Canyon Lopes +10.5").teams, ["grand canyon lopes"]);
expect("(c) Charlotte", parsedTeams("cbb Charlotte ML").teams.length, 1);
expect("(c) UNC is still North Carolina", parsedTeams("cbb UNC ML").teams.map((t) => t.includes("north carolina") || t === "unc"), [true]);
expect("(c) BYU in football", parsedTeams("ncaaf BYU +1.5").sport, "NCAAF");

// ---- (d) a school with someone else's mascot ----
expect("(d) BYU Lopes names nobody", parsedTeams("cbb Brigham Young Lopes ML").teams, []);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
