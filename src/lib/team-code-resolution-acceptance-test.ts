// Proof that a pro team written as its code ("NYJ -4.5") imports onto that team's game - run with:
//   npx tsx src/lib/team-code-resolution-acceptance-test.ts
//
// The reported line (Dec 20 2026): Black Sheep's "NFL NYJ -4.5" was refused as "couldn't match to today's schedule"
// with the Jets playing that afternoon. The parser knew no NFL team code at all, so the pick carried no team. #704
// listed the three NFL codes no other team shares (NYJ, NYG, LAR); this covers the rest ("KC", "NE", "CLE" ...),
// which other leagues' teams share and so can only be read once the league is known.
//
//   PART A - a code with its league stated ("NFL NYJ -4.5"): every listed team, by its code, reads as the team the
//            score feed names; a code from another league, or written in lower case, reads as nothing.
//   PART B - a code with no league ("NYJ -4.5"): the live-schedule pass places it only when exactly one team on the
//            slate answers to it and nothing else in the line names a team.
//
// No test framework in this repo. console.logs PASS/FAIL, exits non-zero on any failure.
import { parseCatalog, TEAM_NICKNAME_CANONICAL } from "./parse-catalog";
import { resolveLineAgainstLiveTeams, type LiveTeam } from "./live-team-fallback";
import { recoverUnresolvedLines } from "./recover-unresolved-lines";
import { teamShortName } from "./team-abbreviations";
import { teamNameEndsWith } from "./team-name-match";
import { PRO_TEAMS } from "./__fixtures__/pro-teams";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const picks = (line: string) => parseCatalog(`Black Sheep\n${line}`, []).picks;
// Canonical names, so a code listed as an alias since #704 ("nyj" -> "new york jets") compares like any other read.
const teams = (line: string) => picks(line)[0]?.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n) ?? null;

// ---- PART A ------------------------------------------------------------------------------------------------------
check("the reported line: NFL NYJ -4.5 is the Jets", teams("NFL NYJ -4.5"), ["new york jets"]);
check("a code with a listed code: NFL NYJ vs ARI ML", teams("NFL NYJ vs ARI ML"), ["new york jets", "arizona cardinals"]);
check("NFL KC -3 is the Chiefs", teams("NFL KC -3"), ["chiefs"]);
check("NFL NE ML is the Patriots", teams("NFL NE ML"), ["patriots"]);
check("two codes are the game: NFL NYG vs CLE under 41.5", teams("NFL NYG vs CLE under 41.5"), ["new york giants", "browns"]);
check("odds and units after the code: NFL GB -7 (-110) 2u", teams("NFL GB -7 (-110) 2u"), ["packers"]);
check("NBA PHX ML is the Suns", teams("NBA PHX ML"), ["suns"]);
check("NHL UTAH ML is the Mammoth", teams("NHL UTAH ML"), ["mammoth"]);
check("a code in lower case is no team: NFL ne -3", teams("NFL ne -3"), []);
check("another league's code is no team: NFL NYR ML", teams("NFL NYR ML"), []);
check("a named team is unchanged: NFL Jets -4.5", teams("NFL Jets -4.5"), teams("NFL New York Jets -4.5"));
check("a shared code with no league waits for the schedule pass: KC -3", parseCatalog("Black Sheep\nKC -3", []).unresolved, ["KC -3"]);

// Every listed pro team, by its code, under its own league, lands on the name the score feed gives it.
const missed: string[] = [];
for (const [league, name] of PRO_TEAMS) {
  if (league === "CFL" || league === "KBO") continue;
  const code = teamShortName(name);
  if (code === name) continue;
  // The NBA / NHL codes listed as aliases before this change read as the alias, which names the team the same way.
  const read = (teams(`${league} ${code} ML`) ?? []).map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n);
  if (read.length !== 1 || !teamNameEndsWith(name, read[0])) missed.push(`${league} ${code} (${name}) -> ${JSON.stringify(read)}`);
}
check("every pro team reads by its code under its league", missed, []);

// ---- PART B ------------------------------------------------------------------------------------------------------
const slate: LiveTeam[] = [
  { sport: "NFL", name: "New York Jets" },
  { sport: "NFL", name: "Arizona Cardinals" },
  { sport: "NFL", name: "Kansas City Chiefs" },
  { sport: "MLB", name: "Kansas City Royals" },
  { sport: "NBA", name: "New York Knicks" },
  { sport: "NFL", name: "Cleveland Browns" },
];
const read = (line: string) => {
  const r = resolveLineAgainstLiveTeams(line, slate);
  return r.status === "resolved" ? r.matchedName : r.status;
};
check("NYJ -4.5 is the Jets", read("NYJ -4.5"), "New York Jets");
check("CLE +3 is the Browns", read("CLE +3"), "Cleveland Browns");
check("ARI ML is the Cardinals", read("ARI ML"), "Arizona Cardinals");
check("KC -3 with the Chiefs and the Royals both on the slate is not guessed", read("KC -3"), "ambiguous");
check("a code in front of another name is not that team: NY Mets ML", read("NY Mets ML"), "unresolved");
check("a code in front of a player is not a team line", read("NYJ Garrett Wilson over 50.5 rec yds"), "unresolved");
check("a code no slate team answers to stays unresolved: NE ML", read("NE ML"), "unresolved");

const recovered = recoverUnresolvedLines(["CLE +3"], ["Black Sheep"], slate, []);
check(
  "the schedule pass recovers CLE +3 for its capper onto the Browns",
  recovered.recovered.map((p) => [p.capperName, p.sportName, p.description, p.teamNicknames]),
  [["Black Sheep", "NFL", "CLE +3", ["cleveland browns"]]]
);

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
