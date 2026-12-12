// Proof for the "A vs B" fight-line guard in parse-catalog.ts
// (findMatchupPlayerPick) - run with:
//   npx tsx src/lib/mma-matchup-evidence-acceptance-test.ts
//
// Before this fix any "Two Words vs Two Words <ML|Over N|+N>" line was tagged
// MMA. Real prod mistags: "Sacred Heart vs New Hampshire Under 41.5" (FCS
// football total, graded as an MMA loss) and "Juan Manuel Cerundolo vs Miomir
// Kecmanovic over 22.5" (tennis games total). Real fight lines must still read
// as MMA.
import { parseCatalog } from "@/lib/parse-catalog";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : ` - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const sportOf = (line: string) => parseCatalog(`Capper\n${line}`, []).picks[0]?.sportName ?? null;
const notMma = (line: string) => check(`'${line}' is not tagged MMA`, sportOf(line) === "MMA", false);
const isMma = (line: string) => check(`'${line}' is MMA`, sportOf(line), "MMA");

// The two real mistags.
notMma("Sacred Heart vs New Hampshire Under 41.5");
notMma("Juan Manuel Cerundolo vs Miomir Kecmanovic over 22.5");
// Same shapes, other bets.
notMma("Sacred Heart vs New Hampshire ML");
notMma("Sacred Heart vs New Hampshire +3.5");
notMma("Ohio State vs Michigan Over 45.5");
notMma("Boston Celtics vs Miami Heat Over 220.5");

// Real fight lines.
isMma("Islam Makhachev vs Ian Machado Garry ML");
isMma("Islam Makhachev vs Ian Machado Garry Over 2.5");
isMma("Charles Oliveira vs Mateusz Gamrot Under 3.5 Rounds");
isMma("Alex Pereira vs Magomed Ankalaev Over 1.5 (2u)");
isMma("Jiri Prochazka vs Jamahal Hill ML -150");

// A spread on a fight only counts when the text says UFC/MMA.
notMma("Alex Pereira vs Magomed Ankalaev -1.5");

// The unresolved line is kept for review, never dropped.
{
  const { picks, unresolved } = parseCatalog(`Capper\nSacred Heart vs New Hampshire Under 41.5`, []);
  check("FCS total: nothing silently dropped", picks.length + unresolved.length >= 1, true);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASSED");
