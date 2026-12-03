// College team aliases and the hyphen rule (2026-12-02). Telegram, BET Sharper, received 2026-12-02 19:15:31Z:
// "cbb Tennessee-Martin over 145.5". The parser matched "Tennessee" inside "Tennessee-Martin" (a hyphen counted as a
// word boundary and the stand-alone check only looked past a space), so the line resolved to the Volunteers' next
// game, Sun Dec 6 NC State @ Tennessee, and was held as "4 days away". The right game was that day's UT Martin @
// Eastern Kentucky. ESPN: "UT Martin Skyhawks" (abbreviation UTM); the Odds API: "Tenn-Martin Skyhawks".
//
// Pinned:
//   (a) the Dec 2 line -> UT Martin, and the day rule picks UT Martin @ E Kentucky (from either feed's listing)
//   (b) "cbb Tennessee ML" -> the Volunteers
//   (c) every listed alias resolves to its own school, never the base school (Tennessee, Texas, North Carolina,
//       Arkansas, Louisiana, Texas A&M, Southern Illinois, Miami)
//   (d) a hyphen joins words: a school next to a non-team hyphenated word never stands; "Duke-UNC under 150" is still
//       a two-team game, and resolves to that game
//   (e) NCAAF feed teams carry the same aliases ("cfb Tennessee-Martin +7")
//   (f) generated abbreviations are safe: initialisms only, none is a pro team / another league's key, none denylisted
//   (g) learned aliases: what an "Other game…" answer teaches, and a learned alias used on the next import
//
// No DB, no network. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/college-team-alias-resolution-acceptance-test.ts
import { parseCatalog, findTeamNicknames, TEAM_NICKNAME_CANONICAL } from "@/lib/parse-catalog";
import { NCAAB_LISTED_TEAMS, NCAAB_GENERATED_ALIASES, NCAAB_SCHOOLS, withCollegeSchoolAliases } from "@/lib/college-teams";
import { NCAAB_D1_TEAMS } from "@/lib/generated/college-teams.generated";
import { buildFeedTeams, findFeedTeamHits, type FeedTeam } from "@/lib/feed-teams";
import { teamNameEndsWith } from "@/lib/team-name-match";
import { decideLearnedAlias, normalizeAliasText, pickTeamText, withLearnedAliases } from "@/lib/learned-team-alias";
import { resolveTokenDayGameFromFeeds, type OddsGame, type ScoreGame } from "@/server/data/odds";
import { easternDateKey } from "@/lib/dates";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

// The parsed pick's teams as full school names (the import maps each nickname through TEAM_NICKNAME_CANONICAL).
function parsedTeams(line: string, feedTeams: FeedTeam[] = NCAAB_LISTED_TEAMS): { sport: string; teams: string[] } {
  const r = parseCatalog("BET Sharper\n" + line, ["BET Sharper"], undefined, feedTeams);
  const p = r.picks[0];
  if (!p) return { sport: "", teams: [] };
  return { sport: p.sportName, teams: p.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n) };
}

const score = (id: string, home: string, away: string, commenceTime: string, status: ScoreGame["status"] = "preview"): ScoreGame => ({
  id,
  homeTeam: home,
  awayTeam: away,
  status,
  scores: null,
  commenceTime,
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
});
const odds = (id: string, home: string, away: string, commenceTime: string): OddsGame =>
  ({ id, sportKey: "basketball_ncaab", homeTeam: home, awayTeam: away, commenceTime, bookmakers: [] }) as unknown as OddsGame;
const NCAAB = "basketball_ncaab";
const matchesAll = (nicknames: string[]) => (g: { homeTeam: string; awayTeam: string }) =>
  nicknames.every((n) => teamNameEndsWith(g.homeTeam, n, NCAAB) || teamNameEndsWith(g.awayTeam, n, NCAAB));

// ---- (a) the reported line ----
{
  const received = new Date("2026-12-02T19:15:31.900Z");
  const parsed = parsedTeams("cbb Tennessee-Martin over 145.5");
  expect("(a) Tennessee-Martin over 145.5 -> NCAAB UT Martin", parsed, { sport: "NCAAB", teams: ["ut martin skyhawks"] });

  const day = { requestDay: easternDateKey(received), namedDay: null };
  const scores = [
    score("401-utm-eku", "Eastern Kentucky Colonels", "UT Martin Skyhawks", "2026-12-03T00:00:00Z"),
    score("401-tenn", "Tennessee Volunteers", "Memphis Tigers", "2026-12-01T00:00:00Z", "final"),
  ];
  const schedule = [score("sched-ncst-tenn", "Tennessee Volunteers", "NC State Wolfpack", "2026-12-06T20:00:00Z")];
  const r = resolveTokenDayGameFromFeeds(scores, [], matchesAll(parsed.teams), received, null, day, schedule, NCAAB);
  expect("(a) day rule -> today's UT Martin @ E Kentucky", r.game?.id ?? null, "401-utm-eku");

  // Only the Odds API lists it yet, in its own spelling.
  const r2 = resolveTokenDayGameFromFeeds([], [odds("odds-utm-eku", "Eastern Kentucky Colonels", "Tenn-Martin Skyhawks", "2026-12-03T00:00:00Z")], matchesAll(parsed.teams), received, null, day, schedule, NCAAB);
  expect("(a) the Odds API's Tenn-Martin Skyhawks listing is the same game", r2.game?.homeTeam ?? null, "Eastern Kentucky Colonels");
  expect("(a) never the Volunteers' Dec 6 game", [r.game?.id, r2.game?.id].includes("sched-ncst-tenn"), false);
}

// ---- (b) the Volunteers themselves ----
expect("(b) cbb Tennessee ML -> Tennessee Volunteers", parsedTeams("cbb Tennessee ML"), { sport: "NCAAB", teams: ["tennessee volunteers"] });
expect("(b) cbb Tennessee -4.5 -> Tennessee Volunteers", parsedTeams("cbb Tennessee -4.5"), { sport: "NCAAB", teams: ["tennessee volunteers"] });

// ---- (c) every alias pair -> its own school ----
const PAIRS: [string, string][] = [
  ["Tennessee-Martin", "ut martin skyhawks"],
  ["Tennessee Martin", "ut martin skyhawks"],
  ["UT Martin", "ut martin skyhawks"],
  ["UT-Martin", "ut martin skyhawks"],
  ["Tenn-Martin", "ut martin skyhawks"],
  ["UTM", "ut martin skyhawks"],
  ["UT Arlington", "ut arlington mavericks"],
  ["Texas-Arlington", "ut arlington mavericks"],
  ["Texas Arlington", "ut arlington mavericks"],
  ["UTRGV", "ut rio grande valley vaqueros"],
  ["UT Rio Grande Valley", "ut rio grande valley vaqueros"],
  ["Texas-Rio Grande Valley", "ut rio grande valley vaqueros"],
  ["UNC Wilmington", "unc wilmington seahawks"],
  ["UNC-Wilmington", "unc wilmington seahawks"],
  ["UNCW", "unc wilmington seahawks"],
  ["North Carolina-Wilmington", "unc wilmington seahawks"],
  ["UNC Greensboro", "unc greensboro spartans"],
  ["UNC-Greensboro", "unc greensboro spartans"],
  ["UNCG", "unc greensboro spartans"],
  ["Arkansas-Pine Bluff", "arkansas-pine bluff golden lions"],
  ["Arkansas Pine Bluff", "arkansas-pine bluff golden lions"],
  ["UAPB", "arkansas-pine bluff golden lions"],
  ["Louisiana-Monroe", "ul monroe warhawks"],
  ["UL Monroe", "ul monroe warhawks"],
  ["ULM", "ul monroe warhawks"],
  ["Texas A&M-Corpus Christi", "texas a&m-corpus christi islanders"],
  ["Texas A&M Corpus Christi", "texas a&m-corpus christi islanders"],
  ["SIU-Edwardsville", "siu edwardsville cougars"],
  ["SIU Edwardsville", "siu edwardsville cougars"],
  ["SIUE", "siu edwardsville cougars"],
  ["Tennessee Tech", "tennessee tech golden eagles"],
  ["Tennessee State", "tennessee state tigers"],
  ["Tennessee St", "tennessee state tigers"],
  ["Chattanooga", "chattanooga mocs"],
  ["UT Chattanooga", "chattanooga mocs"],
  ["UT-Chattanooga", "chattanooga mocs"],
  ["Cal State Fullerton", "cal state fullerton titans"],
  ["Cal St Fullerton", "cal state fullerton titans"],
  ["CS Fullerton", "cal state fullerton titans"],
  ["Miami (OH)", "miami (oh) redhawks"],
  ["Miami OH", "miami (oh) redhawks"],
  ["Miami-Ohio", "miami (oh) redhawks"],
];
const BASE_SCHOOLS = [
  "tennessee volunteers",
  "texas longhorns",
  "north carolina tar heels",
  "arkansas razorbacks",
  "louisiana ragin' cajuns",
  "texas a&m aggies",
  "southern illinois salukis",
  "miami hurricanes",
  "ohio bobcats",
];
for (const [typed, school] of PAIRS) {
  for (const line of [`cbb ${typed} ML`, `cbb ${typed} over 140.5`]) {
    const { teams } = parsedTeams(line);
    expect(`(c) ${line} -> ${school}`, teams, [school]);
    expect(`(c) ${line} is not a base school`, teams.some((t) => BASE_SCHOOLS.includes(t)), false);
  }
}

// ---- (d) the hyphen rule ----
{
  const onlyTennessee = NCAAB_LISTED_TEAMS.filter((t) => t.location === "Tennessee");
  expect("(d) Tennessee does not stand inside Tennessee-Martin", findFeedTeamHits("Tennessee-Martin over 145.5", onlyTennessee).length, 0);
  expect("(d) Tennessee -4.5 (a line, not a word) still stands", findFeedTeamHits("Tennessee -4.5", onlyTennessee).length, 1);
  expect("(d) Tennessee-ML (a bet word) still stands", findFeedTeamHits("Tennessee-ML", onlyTennessee).length, 1);

  const duke = parsedTeams("cbb Duke-UNC under 150");
  expect("(d) Duke-UNC under 150 -> a two-team NCAAB game", duke, { sport: "NCAAB", teams: ["duke blue devils", "north carolina tar heels"] });
  const nicknames = parseCatalog("BET Sharper\ncbb Duke-UNC under 150", ["BET Sharper"], undefined, NCAAB_LISTED_TEAMS).picks[0].teamNicknames.map(
    (n) => TEAM_NICKNAME_CANONICAL[n] ?? n
  );
  const at = new Date("2027-02-07T18:00:00Z");
  const games = [
    score("duke-unc", "North Carolina Tar Heels", "Duke Blue Devils", "2027-02-07T23:30:00Z"),
    score("duke-other", "Duke Blue Devils", "Wake Forest Demon Deacons", "2027-02-04T00:00:00Z", "final"),
  ];
  const r = resolveTokenDayGameFromFeeds(games, [], matchesAll(nicknames), at, null, { requestDay: easternDateKey(at), namedDay: null }, [], NCAAB);
  expect("(d) Duke-UNC resolves to the Duke / UNC game", r.game?.id ?? null, "duke-unc");
  expect("(d) Duke vs UNC under 150 unchanged", parsedTeams("cbb Duke vs UNC under 150").teams, ["duke blue devils", "north carolina tar heels"]);
}

// ---- (e) NCAAF feed teams carry the aliases ----
{
  const football = withCollegeSchoolAliases(
    buildFeedTeams("NCAAF", [
      { homeTeam: "UT Martin Skyhawks", awayTeam: "Tennessee State Tigers", homeLocation: "UT Martin", awayLocation: "Tennessee State" },
      { homeTeam: "Tennessee Volunteers", awayTeam: "Vanderbilt Commodores", homeLocation: "Tennessee", awayLocation: "Vanderbilt" },
    ])
  );
  const teams = [...football, ...NCAAB_LISTED_TEAMS];
  expect("(e) cfb Tennessee-Martin +7 -> NCAAF UT Martin", parsedTeams("cfb Tennessee-Martin +7", teams), { sport: "NCAAF", teams: ["ut martin skyhawks"] });
  expect("(e) cfb UTM +7 -> NCAAF UT Martin", parsedTeams("cfb UTM +7", teams), { sport: "NCAAF", teams: ["ut martin skyhawks"] });
}

// ---- (f) abbreviation safety ----
{
  const generated = Object.values(NCAAB_GENERATED_ALIASES).flat();
  for (const word of ["for", "win", "can", "long", "day", "hou", "cle", "mia", "tenn", "jax", "uta", "usa", "isu", "psu", "miss", "most"]) {
    expect(`(f) "${word}" is not a generated key`, generated.includes(word), false);
  }
  const PRO = ["NBA", "NFL", "MLB", "NHL", "WNBA", "CFL", "KBO"];
  const abbreviations = new Set(NCAAB_D1_TEAMS.map((t) => t.abbreviation.toLowerCase()));
  const clashes = generated.filter((k) => abbreviations.has(k) && PRO.some((s) => findTeamNicknames(k + " ml", s).length > 0));
  expect("(f) no generated abbreviation is a pro team key", clashes, []);
  const owners = new Map<string, Set<string>>();
  for (const [key, canonical] of NCAAB_SCHOOLS) owners.set(key, (owners.get(key) ?? new Set()).add(canonical));
  expect("(f) no generated key names two schools", generated.filter((k) => (owners.get(k)?.size ?? 0) > 1), []);
  const ncaafOther = generated.filter((k) => {
    const hit = findTeamNicknames(k + " ml", "NCAAF")[0];
    const school = NCAAB_SCHOOLS.find(([key]) => key === k)?.[1];
    return hit !== undefined && (TEAM_NICKNAME_CANONICAL[hit] ?? hit) !== school;
  });
  expect("(f) no generated key is another school's NCAAF key", ncaafOther, []);
}

// ---- (g) learned aliases ----
{
  expect("(g) team text of the reported line", pickTeamText("cbb Tennessee-Martin over 145.5"), "Tennessee-Martin");
  expect("(g) team text stops at a spread", pickTeamText("NCAAB Tenn Mrtn -3.5 (-110)"), "Tenn Mrtn");
  expect("(g) a matchup is never one team's text", pickTeamText("cbb Duke vs UNC under 150"), null);
  expect("(g) normalized form", normalizeAliasText("Tenn-Mártin  "), "tenn martin");

  const game = { homeTeam: "Eastern Kentucky Colonels", awayTeam: "UT Martin Skyhawks" };
  const total = decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Tenn Mrtn over 145.5", game, side: null, resolvedTeams: [] });
  expect("(g) a total names exactly one plausible team -> learned for it", total, { sportName: "NCAAB", aliasText: "tenn mrtn", teamName: "UT Martin Skyhawks" });
  expect(
    "(g) a total that already resolves to a team in the game -> nothing learned",
    decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Tennessee-Martin over 145.5", game, side: null, resolvedTeams: ["UT Martin Skyhawks"] }),
    null
  );
  expect(
    "(g) a total that names neither team plausibly -> nothing learned",
    decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Skyhawk Nation over 145.5", game: { homeTeam: "Eastern Kentucky Colonels", awayTeam: "Morehead State Eagles" }, side: null, resolvedTeams: [] }),
    null
  );
  expect(
    "(g) a total plausibly naming both teams -> nothing learned",
    decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Kentucky State over 140", game: { homeTeam: "Eastern Kentucky Colonels", awayTeam: "Western Kentucky Hilltoppers" }, side: null, resolvedTeams: [] }),
    null
  );
  expect(
    "(g) a side bet: the clicked team",
    decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Skyhawks of Martin +4", game, side: "AWAY", resolvedTeams: [] }),
    { sportName: "NCAAB", aliasText: "skyhawks of martin", teamName: "UT Martin Skyhawks" }
  );
  expect(
    "(g) a side bet whose text plausibly names the OTHER team -> nothing learned",
    decideLearnedAlias({ sportName: "NCAAB", lineText: "cbb Tenn Mrtn +4", game, side: "HOME", resolvedTeams: [] }),
    null
  );
  expect(
    "(g) a pro league -> nothing learned",
    decideLearnedAlias({ sportName: "NBA", lineText: "Lakerz ML", game: { homeTeam: "Los Angeles Lakers", awayTeam: "Boston Celtics" }, side: "HOME", resolvedTeams: [] }),
    null
  );

  // The next import: the same spelling resolves on its own with the learned alias, and not without it.
  expect("(g) before learning: Tenn Mrtn resolves to nothing", parsedTeams("cbb Tenn Mrtn over 145.5").teams, []);
  const learned = withLearnedAliases(NCAAB_LISTED_TEAMS, [total!]);
  expect("(g) after learning: Tenn Mrtn -> UT Martin", parsedTeams("cbb Tenn Mrtn over 145.5", learned).teams, ["ut martin skyhawks"]);
  expect("(g) after learning: hyphenated Tenn-Mrtn too", parsedTeams("cbb Tenn-Mrtn over 145.5", learned).teams, ["ut martin skyhawks"]);
  expect("(g) a learned alias stays in its league", withLearnedAliases(NCAAB_LISTED_TEAMS, [{ ...total!, sportName: "NCAAF" }]) === NCAAB_LISTED_TEAMS, false);
  expect(
    "(g) ...and does not join an NCAAB team",
    parsedTeams("cbb Tenn Mrtn over 145.5", withLearnedAliases(NCAAB_LISTED_TEAMS, [{ ...total!, sportName: "NCAAF" }])).teams,
    []
  );
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
