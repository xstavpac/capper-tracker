// lib/namesake-schools.ts, pure parts: which schools share a place name, renaming the school in a pick's text, and the
// switch rule. The import-path replay is src/server/data/namesake-school-import-acceptance-test.ts. Run with:
//   npx tsx src/lib/namesake-schools-acceptance-test.ts
import { decideNamesake, namesakeSchools, renameSchoolInText, type NamesakeCandidate } from "@/lib/namesake-schools";
import type { LeagueFitBet } from "@/lib/league-line-fit";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

// ---- namesakes ----
expect("College of Charleston <-> Charleston Southern", namesakeSchools("charleston cougars", "NCAAB"), ["charleston southern buccaneers"]);
expect("and back", namesakeSchools("Charleston Southern Buccaneers", "NCAAB"), ["charleston cougars"]);
expect("Miami -> Miami (OH)", namesakeSchools("miami hurricanes", "NCAAB"), ["miami (oh) redhawks"]);
expect("Kansas -> Kansas City, Kansas State", namesakeSchools("kansas jayhawks", "NCAAB"), ["kansas city roos", "kansas state wildcats"]);
expect("football keeps only football schools (no Kansas City)", namesakeSchools("kansas jayhawks", "NCAAF"), ["kansas state wildcats"]);
expect("football: a basketball-only school has none", namesakeSchools("charleston cougars", "NCAAF"), []);
expect("Duke has none", namesakeSchools("duke blue devils", "NCAAB"), []);
expect("a name not on the list has none", namesakeSchools("ucla", "NCAAB"), []);
expect("Virginia is not West Virginia's namesake (place must lead)", namesakeSchools("virginia cavaliers", "NCAAB").includes("west virginia mountaineers"), false);

// ---- renaming ----
const csu = "charleston southern buccaneers";
expect("the bot's full name", renameSchoolInText("College of Charleston Cougars +12.5", "charleston cougars", csu), "Charleston Southern Buccaneers +12.5");
expect("the bare place", renameSchoolInText("Charleston +12.5", "charleston cougars", csu), "Charleston Southern Buccaneers +12.5");
expect("an alias", renameSchoolInText("CofC over 150.5", "charleston cougars", csu), "Charleston Southern Buccaneers over 150.5");
expect("the text does not name the school -> unchanged", renameSchoolInText("Old Dominion -12.5", "charleston cougars", csu), "Old Dominion -12.5");

// ---- the rule ----
const spread = (line: number | null, period = "FULL_GAME"): LeagueFitBet => ({ betType: "SPREAD", period, line });
const c = (nickname: string, o: Partial<NamesakeCandidate> = {}): NamesakeCandidate => ({ nickname, hasGame: true, onDay: true, playable: true, fit: "fit", exact: false, ...o });
const ownLater = c("charleston cougars", { onDay: false, fit: "no" });
expect("named school off that day, one namesake fits -> switch", decideNamesake(spread(12.5), ownLater, [c(csu, { exact: true })]).kind, "switch");
expect("named school plays that day -> keep", decideNamesake(spread(12.5), c("charleston cougars", { fit: "no" }), [c(csu, { exact: true })]).kind, "keep");
expect("named school has no game at all, one namesake fits -> switch", decideNamesake(spread(12.5), c("charleston cougars", { hasGame: false, onDay: false }), [c(csu)]).kind, "switch");
expect("namesake's line does not fit -> keep", decideNamesake(spread(12.5), ownLater, [c(csu, { fit: "no" })]).kind, "keep");
expect("namesake's line unknown (no market) -> keep", decideNamesake(spread(12.5), ownLater, [c(csu, { fit: "unknown" })]).kind, "keep");
expect("namesake on another day -> keep", decideNamesake(spread(12.5), ownLater, [c(csu, { onDay: false })]).kind, "keep");
expect("namesake's game already over on a real-time line -> keep", decideNamesake(spread(12.5), ownLater, [c(csu, { playable: false })]).kind, "keep");
expect("moneyline -> keep", decideNamesake({ betType: "MONEYLINE", period: "FULL_GAME", line: null }, ownLater, [c(csu)]).kind, "keep");
expect("first half -> keep", decideNamesake(spread(6.5, "FIRST_HALF"), ownLater, [c(csu)]).kind, "keep");
expect("team total -> keep", decideNamesake({ betType: "TEAM_TOTAL", period: "FULL_GAME", line: 70.5 }, ownLater, [c(csu)]).kind, "keep");
expect("two fit, one exact -> the exact one", decideNamesake(spread(5), ownLater, [c("a"), c("b", { exact: true })]), {
  kind: "switch",
  nickname: "b",
  reason: "the named school has no game that day; b does, and its posted line is the pick's number",
});
expect("two fit, both exact -> keep", decideNamesake(spread(5), ownLater, [c("a", { exact: true }), c("b", { exact: true })]).kind, "keep");
expect("two fit, neither exact -> keep", decideNamesake(spread(5), ownLater, [c("a"), c("b")]).kind, "keep");
expect("own later game exact, namesake only fits -> keep", decideNamesake(spread(11.5), c("charleston cougars", { onDay: false, fit: "fit", exact: true }), [c(csu)]).kind, "keep");
expect("own later game exact, namesake exact too -> switch (the day decides)", decideNamesake(spread(11.5), c("charleston cougars", { onDay: false, fit: "fit", exact: true }), [c(csu, { exact: true })]).kind, "switch");

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nall passed");
