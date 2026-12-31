// "Miami Florida", the Telegram bot's spelling of the Miami Hurricanes (2026-12-30). Two lines came back
// GAME_UNMATCHED though the Hurricanes played that night (Miami @ Utah):
//   - "ncaaf Miami Florida +1.5 5u" (Pardon My Pick)
//   - "ncaaf Miami Florida ML (vs Utah Utes 12/30) 6u" (MidwestMikeSports)
// "Miami" matched the Hurricanes and "Florida" matched the Gators as a second team, so the importer looked for a
// Miami vs Florida game, and the second line for a game with three teams in it.
//
// Pinned:
//   (a) both reported lines -> the Hurricanes alone (plus Utah where the line names it), and the day rule picks
//       that night's game
//   (b) the close variants read the same: "Miami FL", "Miami (FL)", "Miami Fla", "Miami Florida Hurricanes",
//       in football and basketball, with and without the live feed
//   (c) the names around it keep their meaning: Miami (OH) / Miami Ohio are the RedHawks, bare "Miami" and bare
//       "Florida" stay questions, the Gators, Florida State and the Miami pro teams read as before, and
//       "Miami vs Florida" is still two teams
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/college-bot-miami-florida-acceptance-test.ts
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

// The NCAAF score feed as getImportFeedTeams builds it: the Dec 30 game, plus the RedHawks and the Gators so the
// names around "Miami Florida" are on the list too.
const FOOTBALL = withCollegeSchoolAliases(
  buildFeedTeams("NCAAF", [
    { homeTeam: "Utah Utes", awayTeam: "Miami Hurricanes", homeLocation: "Utah", awayLocation: "Miami", homeShortName: "Utah", awayShortName: "Miami" },
    { homeTeam: "Ohio Bobcats", awayTeam: "Miami (OH) RedHawks", homeLocation: "Ohio", awayLocation: "Miami (OH)", homeShortName: "Ohio", awayShortName: "Miami (OH)" },
    { homeTeam: "Florida Gators", awayTeam: "Florida State Seminoles", homeLocation: "Florida", awayLocation: "Florida State", homeShortName: "Florida", awayShortName: "Florida State" },
  ])
);
const FEED: FeedTeam[] = [...FOOTBALL, ...NCAAB_LISTED_TEAMS];

function parsedTeams(line: string, feed: FeedTeam[] | undefined = FEED): { sport: string; teams: string[] } {
  const r = parseCatalog("Vinny\n" + line, ["Vinny"], undefined, feed);
  const p = r.picks[0];
  if (!p) return { sport: "", teams: [] };
  return { sport: p.sportName, teams: p.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n) };
}
const teamsOf = (line: string) => parsedTeams(line).teams;
const sorted = (xs: string[]) => [...xs].sort();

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

// That night's game, plus a Gators game and a RedHawks game the same evening so neither can pull the pick away.
const DEC30 = [
  score("401-utah", "Utah Utes", "Miami Hurricanes", "2026-12-31T01:30Z"),
  score("401-fla", "Florida Gators", "Florida State Seminoles", "2026-12-31T00:00Z"),
  score("401-moh", "Ohio Bobcats", "Miami (OH) RedHawks", "2026-12-31T00:30Z"),
];

// ---- (a) the reported lines ----
{
  const pmp = parsedTeams("ncaaf Miami Florida +1.5 5u");
  expect("(a) Miami Florida +1.5 -> NCAAF Hurricanes alone", pmp, { sport: "NCAAF", teams: ["miami hurricanes"] });
  expect("(a) ...that night's game @ Utah", dayGame("americanfootball_ncaaf", pmp.teams, "2026-12-30T22:42:26Z", DEC30), "401-utah");

  const mms = parsedTeams("ncaaf Miami Florida ML (vs Utah Utes 12/30) 6u");
  expect("(a) Miami Florida ML (vs Utah Utes 12/30) -> Hurricanes and Utah", { sport: mms.sport, teams: sorted(mms.teams) }, { sport: "NCAAF", teams: ["miami hurricanes", "utah utes"] });
  expect("(a) ...that night's game @ Utah", dayGame("americanfootball_ncaaf", mms.teams, "2026-12-30T23:40:40Z", DEC30), "401-utah");
}

// ---- (b) close variants ----
for (const line of [
  "ncaaf Miami FL ML",
  "ncaaf Miami (FL) -3",
  "ncaaf Miami (Fla) -3",
  "ncaaf Miami Fla +1.5",
  "ncaaf Miami, FL +1.5",
  "ncaaf Miami Florida Hurricanes ML",
]) {
  expect(`(b) ${line} -> Hurricanes`, parsedTeams(line), { sport: "NCAAF", teams: ["miami hurricanes"] });
}
expect("(b) cbb Miami Florida -> NCAAB Hurricanes", parsedTeams("cbb Miami Florida -2"), { sport: "NCAAB", teams: ["miami hurricanes"] });
expect("(b) cbb Miami Florida Hurricanes -> NCAAB Hurricanes", parsedTeams("cbb Miami Florida Hurricanes +3"), { sport: "NCAAB", teams: ["miami hurricanes"] });
expect("(b) without the live feed", parsedTeams("ncaaf Miami Florida +1.5 5u", undefined), { sport: "NCAAF", teams: ["miami hurricanes"] });

// ---- (c) the names around it ----
expect("(c) Miami (OH) is the RedHawks", teamsOf("ncaaf Miami (OH) +3"), ["miami (oh) redhawks"]);
expect("(c) Miami Ohio is the RedHawks", teamsOf("ncaaf Miami Ohio +3"), ["miami (oh) redhawks"]);
expect("(c) cbb Miami (OH) RedHawks", teamsOf("cbb Miami (OH) RedHawks +4"), ["miami (oh) redhawks"]);
expect("(c) Miami Hurricanes still read", teamsOf("ncaaf Miami Hurricanes ML"), ["miami hurricanes"]);
expect("(c) Florida Gators still read", teamsOf("ncaaf Florida Gators ML"), ["florida gators"]);
expect("(c) Florida State still reads", teamsOf("ncaaf Florida State +7"), ["florida state seminoles"]);
expect("(c) Miami vs Florida is still two teams", sorted(teamsOf("ncaaf Miami vs Florida under 50")), ["florida gators", "miami hurricanes"]);
{
  const bare = parseCatalog("Vinny\nMiami -3", ["Vinny"], undefined, FEED).picks[0];
  expect("(c) bare Miami stays a question", bare?.ambiguousKey, "miami");
  const fla = parseCatalog("Vinny\nFlorida -3", ["Vinny"], undefined, FEED).picks[0];
  expect("(c) bare Florida stays a question", fla?.ambiguousKey, "florida");
}
expect("(c) Miami Dolphins stay NFL", parsedTeams("Miami Dolphins -3").sport, "NFL");
expect("(c) Miami Heat stay NBA", parsedTeams("Miami Heat ML").sport, "NBA");
expect("(c) Florida Panthers stay NHL", parsedTeams("Florida Panthers ML").sport, "NHL");

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
