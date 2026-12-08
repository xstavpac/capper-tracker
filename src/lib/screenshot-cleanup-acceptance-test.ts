// Screenshot-reader cleanup, no network, no database, no model call: fixed structured replies through buildBlocks and
// fixed text through the catalog parser. Run:  npx tsx src/lib/screenshot-cleanup-acceptance-test.ts
import { buildBlocks, type ScreenshotBet, type ScreenshotLeg } from "@/lib/screenshot-structured";
import { parseCatalog, stripRotationNumber } from "@/lib/parse-catalog";
import { cleanCapperDisplayName } from "@/lib/capper-display-name";
import { extractLine, importLine } from "@/lib/bet-line";
import { settleOutcome } from "@/lib/settle";
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const leg = (selection: string, bet = "", odds = "", league = ""): ScreenshotLeg => ({ league, selection, bet, odds });
const one = (selection: string, bet = "", odds = "", league = ""): ScreenshotBet => ({ units: "", legs: [leg(selection, bet, odds, league)] });
const read = (bets: ScreenshotBet[], name = "Cap") => buildBlocks({ status: "ok", cappers: [{ name, bets }] });
const lines = (bets: ScreenshotBet[]) => read(bets).blocks.flatMap((b) => b.picks);

console.log("## A. one bet written as two");
const EXPECTED = ["NCAAB UMKC/Denver Under 143 -110"];
eq("price as its own bet (odds field)", lines([one("UMKC/DEN", "", "-110", "NCAAB"), one("UMKC/DEN", "U143", "", "NCAAB")]), EXPECTED);
eq("price as its own bet (bet field), line first", lines([one("UMKC/DEN", "U143", "", "NCAAB"), one("UMKC/DEN", "-110", "", "NCAAB")]), EXPECTED);
eq("already one bet", lines([one("UMKC/DEN", "U143", "-110", "NCAAB")]), EXPECTED);
eq("nothing flagged after the merge", read([one("UMKC/DEN", "", "-110", "NCAAB"), one("UMKC/DEN", "U143", "", "NCAAB")]).checkLines, []);
eq("a spread and a total stay two bets", lines([one("Duke", "-4.5", "-110", "NCAAB"), one("Duke/UNC", "O150", "-110", "NCAAB")]).length, 2);
eq("an ML shown as its own pick is not merged", lines([one("Lakers", "ML", "-110"), one("Lakers", "-4.5")]), ["Lakers ML -110", "Lakers -4.5"]);
const ambiguous = read([one("Lakers", "", "-110"), one("Lakers", "-4.5")]);
eq("single team + loose price: both kept", ambiguous.blocks[0].picks, ["Lakers -110", "Lakers -4.5"]);
eq("...and flagged", ambiguous.checkLines, ["Lakers -110"]);
const two = read([one("A/B", "", "-110"), one("A/B", "U143"), one("A/B", "1H U70")]);
eq("two possible lines: nothing merged, nothing dropped", [two.pickCount, two.checkLines], [3, ["A/B -110"]]);
eq("a price with its line already priced: kept and flagged", read([one("A/B", "", "-105"), one("A/B", "U143", "-110")]).checkLines, ["A/B -105"]);
eq("a matchup price with no line at all is flagged", read([one("A/B", "", "-110")]).checkLines, ["A/B -110"]);
eq("a team with a price alone is a moneyline, not flagged", read([one("Lakers", "", "-130")]).checkLines, []);
eq("a pro matchup code is never expanded", lines([one("UTA/DEN", "U230", "", "NBA")]), ["NBA UTA/DEN Under 230"]);

console.log("\n## B. rotation numbers");
eq("reader: 607 LaSalle PK", lines([one("607 LaSalle", "PK")]), ["LaSalle PK"]);
eq("reader: 532 Atlanta Hawks +5.5", lines([one("532 Atlanta Hawks", "+5.5", "", "NBA")]), ["NBA Atlanta Hawks +5.5"]);
for (const [input, out] of [
  ["607 LaSalle PK", "LaSalle PK"],
  ["532 Atlanta Hawks +5.5", "Atlanta Hawks +5.5"],
  ["NBA 532 Atlanta Hawks +5.5", "NBA Atlanta Hawks +5.5"],
  ["306555 UMKC/Denver Under 143", "UMKC/Denver Under 143"],
]) eq(`typed: ${input}`, stripRotationNumber(input), out);
for (const kept of ["76ers -3", "49ers ML", "Over 143", "-110 Lakers", "1H Lakers -2", "1st half Duke -4", "250 Passing Yards Over", "100 UNITS", "500 Club", "225 points earned", "Lakers 220 -110", "12 Lakers -3"])
  eq(`untouched: ${kept}`, stripRotationNumber(kept), kept);
const typed = parseCatalog("Cap\n532 Atlanta Hawks +5.5");
eq("pasted text is cleaned by the parser", [typed.picks[0]?.description, typed.picks[0]?.sportName], ["Atlanta Hawks +5.5", "NBA"]);

console.log("\n## C. PK");
for (const text of ["Cap\nLaSalle PK", "Cap\n607 LaSalle PK"]) {
  const p = parseCatalog(text, [], undefined, NCAAB_LISTED_TEAMS).picks[0];
  eq(`${JSON.stringify(text)}: one NCAAB spread on La Salle, under Cap`, [p?.capperName, p?.sportName, p?.betType, p?.description, p?.teamNicknames], ["Cap", "NCAAB", "SPREAD", "LaSalle PK", ["la salle explorers"]]);
}
eq("stored line is 0", importLine("SPREAD", "LaSalle PK"), 0);
eq("a written number still wins", importLine("SPREAD", "LaSalle +2 PK"), 2);
eq("grading's text fallback is unchanged", extractLine("SPREAD", "LaSalle PK"), null);
const settle = (home: number, away: number) => settleOutcome({ betType: "SPREAD", period: "FULL_GAME", line: 0, side: "HOME", totalSide: null, nrfi: null }, home, away);
eq("a 0 spread: win / loss / push on a tie", [settle(70, 60), settle(60, 70), settle(65, 65)], ["WIN", "LOSS", "PUSH"]);
eq("'Pick Em Kings' is still a capper header", parseCatalog("Pick Em Kings\nLakers ML").picks[0]?.capperName, "Pick Em Kings");

console.log("\n## D. capper names");
eq("the reported name", cleanCapperDisplayName("PhillyGodfather ® Sports..."), "PhillyGodfather");
eq("full display name", cleanCapperDisplayName("PhillyGodfather ® Sports Bettor"), "PhillyGodfather");
eq("badge, handle, time", cleanCapperDisplayName("Sharp Sam ✅ @sharpsam · 2h"), "Sharp Sam");
eq("clock time", cleanCapperDisplayName("Sharp Sam 6:30 PM"), "Sharp Sam");
eq("no sign, no word trimmed", cleanCapperDisplayName("Action Sports"), "Action Sports");
eq("a sign before a real name part only removes the sign", cleanCapperDisplayName("Action™ Network"), "Action Network");
eq("only a handle", cleanCapperDisplayName("@bambino"), "bambino");
eq("the reader names the capper cleanly", read([one("Lakers", "ML")], "PhillyGodfather ® Sports...").blocks[0].capper, "PhillyGodfather");
eq("files under the capper already saved with the junk", parseCatalog("PhillyGodfather\nLakers ML", ["PhillyGodfather ® Sports...", "Philly Seal"]).picks[0]?.capperName, "PhillyGodfather ® Sports...");
eq("files under a cleanly saved capper", parseCatalog("PhillyGodfather ® Sports...\nLakers ML", ["PhillyGodfather"]).picks[0]?.capperName, "PhillyGodfather");

console.log("\n## E. repeated player name");
eq("name in the market line", lines([one("Tyrese Haliburton", "Over 6.5 Tyrese Haliburton - Assists", "", "NBA")]), ["NBA Tyrese Haliburton Over 6.5 Assists"]);
eq("line in the selection", lines([one("Tyrese Haliburton Over 6.5", "Tyrese Haliburton - Assists", "", "NBA")]), ["NBA Tyrese Haliburton Over 6.5 Assists"]);
eq("a team repeated", lines([one("Boston Celtics", "Boston Celtics ML")]), ["Boston Celtics ML"]);
eq("rush/rec yards is untouched", lines([one("Saquon Barkley", "Over 110.5 Rush/Rec Yards", "", "NFL")]), ["NFL Saquon Barkley Over 110.5 Rush/Rec Yards"]);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll passed.");
