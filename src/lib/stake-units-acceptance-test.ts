// Proof for the capper's stake at import (Dec 2026) - run with:
//   npx tsx src/lib/stake-units-acceptance-test.ts
//
// Every pick used to be stored at 1u unless it said "2u" / "2 units". Stav's rules: MAX = 5u,
// N stars = Nu, no stake stated = 1u. A written unit size still wins, and the stake token is
// dropped from the stored text.
import { MAX_STAKE_UNITS, isMaxStake, parseCatalog, parsePickText, stakeToken } from "@/lib/parse-catalog";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}
const units = (line: string) => parsePickText(line).units;
const clean = (line: string) => parsePickText(line).cleanDescription;

console.log("\n########## stars ##########");
check("'Cubs ML 3*' -> 3u", units("Cubs ML 3*"), 3);
check("'Cubs ML 3 *' -> 3u", units("Cubs ML 3 *"), 3);
check("'Cubs ML 4 stars' -> 4u", units("Cubs ML 4 stars"), 4);
check("'Cubs ML 1 star' -> 1u", units("Cubs ML 1 star"), 1);
check("'Cubs ML 2-star' -> 2u", units("Cubs ML 2-star"), 2);
check("'Cubs ML (3*)' -> 3u", units("Cubs ML (3*)"), 3);
check("'Cubs ML ★★★' -> 3u", units("Cubs ML ★★★"), 3);
check("'Cubs ML ⭐⭐⭐⭐' -> 4u", units("Cubs ML ⭐⭐⭐⭐"), 4);
check("'Cubs ML ⭐️⭐️' (with variation selectors) -> 2u", units("Cubs ML ⭐️⭐️"), 2);
check("'3*' dropped from the stored text", clean("Cubs ML 3*"), "Cubs ML");
check("'4 stars' dropped from the stored text", clean("Cubs ML 4 stars"), "Cubs ML");
check("'★★★' dropped from the stored text", clean("Cubs ML ★★★"), "Cubs ML");

console.log("\n########## MAX ##########");
check("MAX_STAKE_UNITS is 5", MAX_STAKE_UNITS, 5);
check("'Cubs ML MAX' -> 5u", units("Cubs ML MAX"), 5);
check("'Cubs ML (MAX)' -> 5u", units("Cubs ML (MAX)"), 5);
check("'Cubs ML max play' -> 5u", units("Cubs ML max play"), 5);
check("'MAX BET Cubs ML' -> 5u", units("MAX BET Cubs ML"), 5);
check("'CUBS ML MAX' (all caps, at the end) -> 5u", units("CUBS ML MAX"), 5);
check("'MAX' dropped from the stored text", clean("Cubs ML MAX"), "Cubs ML");
check("'max play' dropped from the stored text", clean("Cubs ML max play"), "Cubs ML");

console.log("\n########## a written unit size wins ##########");
check("'Cubs ML 2u 3*' -> 2u", units("Cubs ML 2u 3*"), 2);
check("'Cubs ML 5u MAX' -> 5u, MAX dropped", [units("Cubs ML 5u MAX"), clean("Cubs ML 5u MAX")], [5, "Cubs ML"]);
check("'Cubs ML (2u) MAX' -> 2u", units("Cubs ML (2u) MAX"), 2);

console.log("\n########## not a stake ##########");
check("no stake -> 1u", units("Cubs ML"), 1);
check("'Max Fried Under 5.5 Strikeouts' -> 1u (a player, not MAX)", units("Max Fried Under 5.5 Strikeouts"), 1);
check("'MAX FRIED UNDER 5.5 STRIKEOUTS' (all caps) -> 1u", units("MAX FRIED UNDER 5.5 STRIKEOUTS"), 1);
check("'Max Domi' stays in the text", clean("Max Domi Over 0.5 Points").startsWith("Max Domi"), true);
check("'Dallas Stars ML' -> 1u", units("Dallas Stars ML"), 1);
check("'Stars -1.5' -> 1u", units("Stars -1.5"), 1);
check("'Over 8.5*' is not 5 stars", stakeToken("Over 8.5*"), null);
check("'Giants +3*' is not 3 stars", stakeToken("Giants +3*"), null);
check("'25*' is not a star stake", stakeToken("Cubs ML 25*"), null);
check("'3+ receptions' is not a stake", stakeToken("Zach Ertz 3+ receptions"), null);

console.log("\n########## MAX plays are flagged (Pick.maxStake) ##########");
check("'Cubs ML MAX' is a MAX play", isMaxStake("Cubs ML MAX"), true);
check("'Cubs ML max play' is a MAX play", isMaxStake("Cubs ML max play"), true);
check("'Cubs ML 5u MAX' is a MAX play", isMaxStake("Cubs ML 5u MAX"), true);
check("the bot's 'Cubs ML 3u MAX' -> 3u and a MAX play", [units("Cubs ML 3u MAX"), isMaxStake("Cubs ML 3u MAX")], [3, true]);
check("'Cubs ML 3* MAX' is a MAX play (past the stars)", isMaxStake("Cubs ML 3* MAX"), true);
check("'Cubs ML 5u' is not a MAX play", isMaxStake("Cubs ML 5u"), false);
check("'Cubs ML 5*' is not a MAX play", isMaxStake("Cubs ML 5*"), false);
check("'Max Fried Under 5.5 Strikeouts' is not a MAX play", isMaxStake("Max Fried Under 5.5 Strikeouts"), false);
check("no line is not a MAX play", isMaxStake(undefined), false);

console.log("\n########## through the catalog import ##########");
{
  const picks = parseCatalog("SHARP CAPPER\nChicago Cubs ML MAX\nDuke -4.5 3*\nUnder 8.5 Yankees Red Sox", []).picks;
  check("catalog lines -> 5u, 3u, 1u", picks.map((p) => p.units), [5, 3, 1]);
  check("catalog lines: only the MAX line is flagged MAX (from its raw line)", picks.map((p) => isMaxStake(p.raw)), [true, false, false]);
}

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
