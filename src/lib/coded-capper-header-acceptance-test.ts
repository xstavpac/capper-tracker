// Proof for a capper's name written after a league code ("NBA Source") - run with:
//   npx tsx src/lib/coded-capper-header-acceptance-test.ts
//
// A reader that writes the league on every line puts it on the capper's line too. That line used to read as an NBA
// moneyline on a team called "Source" with no capper, so every pick under it had no capper unless the name was
// written "*Source". No test framework in this repo. console.logs PASS/FAIL, exits non-zero on any failure.
// No DB, no network.

import { parseCatalog } from "@/lib/parse-catalog";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const SAVED = ["Source", "Sharp"];
const parse = (text: string, saved: string[] = SAVED, options?: Parameters<typeof parseCatalog>[4]) =>
  parseCatalog(text, saved, undefined, undefined, options);
// capper | sport | line as written
const picksOf = (text: string, saved?: string[], options?: Parameters<typeof parseCatalog>[4]) =>
  parse(text, saved, options).picks.map((p) => `${p.capperName}|${p.sportName}|${p.raw}`);

// ---- 1. The reported paste: every line, the capper's included, starts with "NBA".
const REPORTED = ["NBA Source", "NBA Cavaliers vs Heat Under 236.5", "NBA Bulls vs Magic Under 221.5", "NBA Chicago Bulls +8"].join("\n");
{
  const r = parse(REPORTED);
  check("reported paste: every pick is Source's, the name line is not a pick", r.picks.map((p) => `${p.capperName}|${p.sportName}|${p.raw}`), [
    "Source|NBA|NBA Cavaliers vs Heat Under 236.5",
    "Source|NBA|NBA Bulls vs Magic Under 221.5",
    "Source|NBA|NBA Chicago Bulls +8",
  ]);
  check("reported paste: nothing left without a capper", r.unresolvedCapperNames.filter((n) => n === ""), []);
  check("reported paste: no pick has an empty capper", r.picks.filter((p) => p.capperName === "").length, 0);
}
// The same paste written the two ways that already worked gives the same picks.
check(
  "without the code on the name line: same capper",
  picksOf(REPORTED.replace(/^NBA Source/, "Source")).map((s) => s.split("|")[0]),
  ["Source", "Source", "Source"]
);
check(
  "with the asterisk: still works",
  picksOf(REPORTED.replace(/^NBA Source/, "*Source")).map((s) => s.split("|")[0]),
  ["Source", "Source", "Source"]
);

// ---- 2. A saved capper after a code is that capper's header wherever it is written.
check("saved capper mid-paste, no blank line", picksOf("Sharp\nLakers -5\nNBA Source\nBulls +8"), [
  "Sharp|NBA|Lakers -5",
  "Source|NBA|Bulls +8",
]);
check("saved capper with a section label after it", picksOf("NBA Source Best Bets\nNBA Bulls +8"), ["Source|NBA|NBA Bulls +8"]);
check("emoji, colon and lower case", picksOf("🏀 nba: source\nBulls +8"), ["Source|NBA|Bulls +8"]);
for (const code of ["NFL", "NHL", "MLB", "NCAAB", "CBB", "WNBA"]) {
  check(`"${code} Sharp" heads Sharp's block`, parse(`Source\n${code} Sharp\nLakers -5`).picks.map((p) => p.capperName), ["Sharp"]);
}
// The saved name as written is kept (the import files it under that capper).
check("saved name keeps its saved spelling", picksOf("NBA SOURCE\nBulls +8"), ["Source|NBA|Bulls +8"]);

// ---- 3. A new name after a code heads a block where a block opens (first line, or after a blank line).
check("new name on the paste's first line", picksOf("NBA Kleos\nNBA Bulls +8"), ["Kleos|NBA|NBA Bulls +8"]);
check("new name after a blank line", picksOf("Sharp\nLakers -5\n\nNFL Brad Thomas\nChiefs -3"), ["Sharp|NBA|Lakers -5", "Brad Thomas|NFL|Chiefs -3"]);

// ---- 4. What is NOT a capper's name after a code keeps its old reading.
check("a team after the code is still its moneyline", picksOf("Sharp\nNBA Lakers").map((s) => s.split("|")[0] + "|" + s.split("|")[2]), [
  "Sharp|NBA Lakers",
]);
check("a team named like nothing saved, first line: still a pick", parse("NBA Heat").picks.length, 1);
check("a section label is not a capper: picks stay with Sharp", picksOf("Sharp\n\nNBA Picks\nLakers -5").filter((s) => s.endsWith("Lakers -5")), [
  "Sharp|NBA|Lakers -5",
]);
for (const label of ["NBA Sunday Plays", "NFL Best Bets", "NBA Player Props", "NHL Tonight", "NBA Full Card"]) {
  check(`"${label}" after a blank line is not a capper`, parse(`Sharp\n\n${label}\nLakers -5`).picks.every((p) => p.capperName === "Sharp"), true);
}
check("a new name mid-block (no blank line) is left as before", parse("Sharp\nLakers -5\nNBA Kleos\nBulls +8").picks.every((p) => p.capperName === "Sharp"), true);
check("a bare code is still a sub-header, not a capper", picksOf("Sharp\nNBA\nLakers -5"), ["Sharp|NBA|Lakers -5"]);
check("a code before a pick is still a pick", picksOf("Source\nNBA Chicago Bulls +8"), ["Source|NBA|NBA Chicago Bulls +8"]);
check(
  "a player over a market-only line is not a capper",
  parse("Sharp\n\nNFL James Cook\nAnytime TD").picks.some((p) => p.capperName === "James Cook"),
  false
);

// ---- 5. Automated imports: the capper-name guard still decides on a NEW name; a saved name needs no say-so.
{
  const refuseAll = { acceptNewHeader: () => false };
  const r = parse("Sharp\nLakers -5\n\nNBA Kleos\nBulls +8", SAVED, refuseAll);
  check("guard refuses a new coded name: picks stay with Sharp", r.picks.map((p) => p.capperName), ["Sharp", "Sharp"]);
  check("guard refusal is recorded", r.rejectedHeaders.map((h) => h.text), ["Kleos"]);
  check("guard is not asked about a saved coded name", picksOf("Sharp\nLakers -5\nNBA Source\nBulls +8", SAVED, refuseAll), [
    "Sharp|NBA|Lakers -5",
    "Source|NBA|Bulls +8",
  ]);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
