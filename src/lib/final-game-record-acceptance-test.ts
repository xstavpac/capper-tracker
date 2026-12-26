// finalGameRecord / sumFinalGameRecords / formatWinLoss (final-game-record.ts) - the Live tab's
// Finals list record. Run with: npx tsx src/lib/final-game-record-acceptance-test.ts
import { finalGameRecord, formatWinLoss, sumFinalGameRecords } from "./final-game-record";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
  if (!pass) failures++;
}
const round = (n: number) => Math.round(n * 100) / 100;

{
  const r = finalGameRecord([
    { status: "WIN", units: 1, odds: 150 }, // +1.5
    { status: "WIN", units: 2, odds: -200 }, // +1
    { status: "LOSS", units: 1, odds: -110 }, // -1
    { status: "PUSH", units: 1, odds: -110 },
    { status: "PENDING", units: 1, odds: -110 },
    { status: "CANCELLED", units: 5, odds: -110 },
  ]);
  expect("counts each status, cancelled ignored", [r.wins, r.losses, r.pushes, r.pending], [2, 1, 1, 1]);
  expect("net units: wins at their price, losses at stake", round(r.units), 1.5);
  expect("win-loss with pushes", formatWinLoss(r), "2-1-1");
}
{
  const r = finalGameRecord([{ status: "PENDING", units: 1, odds: -110 }]);
  expect("nothing graded yet -> no win-loss", formatWinLoss(r), null);
  expect("still counts the pending pick", r.pending, 1);
}
{
  const r = finalGameRecord([{ status: "WIN", units: 1, odds: 0 }]);
  expect("an unpriced win pays nothing, still a win", [r.wins, r.units], [1, 0]);
}
{
  const sum = sumFinalGameRecords([
    finalGameRecord([{ status: "WIN", units: 1, odds: 100 }]),
    finalGameRecord([{ status: "LOSS", units: 2, odds: -110 }, { status: "PENDING", units: 1, odds: -110 }]),
  ]);
  expect("sums across games", [sum.wins, sum.losses, sum.pending, sum.units], [1, 1, 1, -1]);
  expect("no pushes -> two-part record", formatWinLoss(sum), "1-1");
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll final-game-record checks passed.");
