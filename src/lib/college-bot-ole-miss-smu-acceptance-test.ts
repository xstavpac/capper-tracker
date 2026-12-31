// Two college football schools the importer did not know in the Telegram bot's spelling, from the 2026-12-31
// GAME_UNMATCHED import lines (bowl day):
//   - "ncaaf Mississippi Rebels -4 1u" (CBLEZ) and "ncaaf Mississippi Rebels over 69.5 2u" (NICKYCASHIN): the bot's
//     model writes Ole Miss by its formal state name. Bare "Mississippi" is no key (it is also Mississippi State), so
//     the line named no school and found no game (Ole Miss vs USC).
//   - "ncaaf Southern Methodist Mustangs +7.5 1H 1u" (DirtyBubbleBets): SMU's formal name, which matched no key
//     (SMU @ UCLA).
//
// Pinned:
//   (a) each reported line -> its school, and the day rule picks that day's game over a Mississippi State game
//   (b) the same spellings in basketball, and without the live feed
//   (c) the names around them keep their meaning: Ole Miss, Mississippi State, Mississippi Valley State, Southern
//       Miss, SMU, UNLV Rebels, and bare "Mississippi" is still not read as Ole Miss
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/college-bot-ole-miss-smu-acceptance-test.ts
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

// The NCAAF score feed as getImportFeedTeams builds it, for the day's games.
const FOOTBALL = withCollegeSchoolAliases(
  buildFeedTeams("NCAAF", [
    { homeTeam: "Ole Miss Rebels", awayTeam: "USC Trojans", homeLocation: "Ole Miss", awayLocation: "USC", homeShortName: "Ole Miss", awayShortName: "USC" },
    { homeTeam: "UCLA Bruins", awayTeam: "SMU Mustangs", homeLocation: "UCLA", awayLocation: "SMU", homeShortName: "UCLA", awayShortName: "SMU" },
    { homeTeam: "Mississippi State Bulldogs", awayTeam: "Baylor Bears", homeLocation: "Mississippi State", awayLocation: "Baylor", homeShortName: "Mississippi St", awayShortName: "Baylor" },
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

// The day's two games, plus a Mississippi State game the same afternoon so "Mississippi" can't drift to it.
const DEC31 = [
  score("401-miss", "Ole Miss Rebels", "USC Trojans", "2026-12-31T20:45Z"),
  score("401-smu", "UCLA Bruins", "SMU Mustangs", "2026-12-31T19:00Z"),
  score("401-msst", "Mississippi State Bulldogs", "Baylor Bears", "2026-12-31T21:00Z"),
];
const NCAAF = "americanfootball_ncaaf";

// ---- (a) the reported lines ----
{
  const cblez = parsedTeams("ncaaf Mississippi Rebels -4 1u");
  expect("(a) Mississippi Rebels -4 -> NCAAF Ole Miss", cblez, { sport: "NCAAF", teams: ["ole miss rebels"] });
  expect("(a) ...the day's game vs USC", dayGame(NCAAF, cblez.teams, "2026-12-31T16:42:39Z", DEC31), "401-miss");

  const nicky = parsedTeams("ncaaf Mississippi Rebels over 69.5 2u");
  expect("(a) Mississippi Rebels over 69.5 -> NCAAF, Ole Miss", { sport: nicky.sport, ole: nicky.teams.includes("ole miss rebels") }, { sport: "NCAAF", ole: true });
  expect("(a) ...never Mississippi State", nicky.teams.includes("mississippi state bulldogs"), false);
  expect("(a) ...the day's game vs USC", dayGame(NCAAF, nicky.teams, "2026-12-31T16:28:27Z", DEC31), "401-miss");

  const dbb = parsedTeams("ncaaf Southern Methodist Mustangs +7.5 1H 1u");
  expect("(a) Southern Methodist Mustangs +7.5 1H -> NCAAF SMU", dbb, { sport: "NCAAF", teams: ["smu mustangs"] });
  expect("(a) ...the day's game @ UCLA", dayGame(NCAAF, dbb.teams, "2026-12-31T16:48:49Z", DEC31), "401-smu");
}

// ---- (b) close variants ----
expect("(b) Southern Methodist without the mascot", parsedTeams("ncaaf Southern Methodist +7.5"), { sport: "NCAAF", teams: ["smu mustangs"] });
expect("(b) Mississippi Rebels ML", parsedTeams("ncaaf Mississippi Rebels ML"), { sport: "NCAAF", teams: ["ole miss rebels"] });
expect("(b) without the live feed: Mississippi Rebels", parsedTeams("ncaaf Mississippi Rebels -4 1u", undefined), { sport: "NCAAF", teams: ["ole miss rebels"] });
expect("(b) without the live feed: Southern Methodist", parsedTeams("ncaaf Southern Methodist Mustangs +7.5", undefined), { sport: "NCAAF", teams: ["smu mustangs"] });
expect("(b) cbb Mississippi Rebels -> NCAAB Ole Miss", parsedTeams("cbb Mississippi Rebels -2"), { sport: "NCAAB", teams: ["ole miss rebels"] });
expect("(b) cbb Southern Methodist Mustangs -> NCAAB SMU", parsedTeams("cbb Southern Methodist Mustangs +3"), { sport: "NCAAB", teams: ["smu mustangs"] });

// ---- (c) the names around them ----
expect("(c) Ole Miss still reads", teamsOf("ncaaf Ole Miss -3"), ["ole miss rebels"]);
expect("(c) Ole Miss Rebels still read", teamsOf("ncaaf Ole Miss Rebels -3"), ["ole miss rebels"]);
expect("(c) Mississippi State still reads", teamsOf("ncaaf Mississippi State +3"), ["mississippi state bulldogs"]);
expect("(c) Mississippi State Bulldogs still read", teamsOf("ncaaf Mississippi State Bulldogs +3"), ["mississippi state bulldogs"]);
expect("(c) Mississippi Valley State", teamsOf("cbb Mississippi Valley State +20"), ["mississippi valley state delta devils"]);
expect("(c) Southern Miss", teamsOf("ncaaf Southern Miss +7"), ["southern miss golden eagles"]);
expect("(c) SMU still reads", teamsOf("ncaaf SMU +7.5"), ["smu mustangs"]);
expect("(c) UNLV Rebels stay UNLV", teamsOf("cbb UNLV Rebels -4"), ["unlv rebels"]);
expect("(c) bare Mississippi is not read as Ole Miss", teamsOf("ncaaf Mississippi -6.5").includes("ole miss rebels"), false);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
