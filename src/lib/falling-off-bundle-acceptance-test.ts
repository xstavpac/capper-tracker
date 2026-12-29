// Falling off's chart: lines that land on the same point are drawn side by side (bundleOffsets), and a
// point no other line shares stays at its true height.
// Run: npx tsx src/lib/falling-off-bundle-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { BUNDLE_PX, bundleOffsets, trendSeries } from "./cappers-panels";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  console.log(`${a === e ? "PASS" : "FAIL"}: ${label}${a === e ? "" : `  got ${a}, expected ${e}`}`);
  if (a !== e) failures++;
}

const res = (wins: number[]) => Array.from({ length: 10 }, (_, i) => wins.includes(i));
// The Dec 28 panel, read off its screenshot: every loss is -10% for everyone, so these share points.
const lines = [
  trendSeries(res([9]), 0.57), // #1: eight straight losses, like #3
  trendSeries(res([2, 9]), 0.655),
  trendSeries(res([8, 9]), 0.57),
  trendSeries(res([4, 5]), 0.55),
  trendSeries(res([3, 7]), 0.55),
];
const off = bundleOffsets(lines);

expect("one offset per point per line", off.map((l) => l.length), [11, 11, 11, 11, 11]);
expect("the shared start is never offset", off.map((l) => l[0]), [0, 0, 0, 0, 0]);
expect("after one loss all five meet: spread evenly, #1 lowest", off.map((l) => l[1]), [2, 1, 0, -1, -2].map((k) => k * BUNDLE_PX));
expect("#1 and #3 share pick 8 (-80%): side by side, #1 lower", [off[0][8], off[2][8]], [BUNDLE_PX / 2, -BUNDLE_PX / 2]);
expect("#1's last point is its own: true height", off[0][10], 0);
expect("#4 and #5 end on the same point (same norm, same record): side by side", [off[3][10], off[4][10]], [BUNDLE_PX / 2, -BUNDLE_PX / 2]);
expect("a line alone on a point is not moved", off[1][3], 0);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
