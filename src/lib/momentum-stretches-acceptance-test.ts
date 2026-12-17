// Admin stretch readout (momentum-stretches.ts): swing legs between turning points that are
// STRETCH_TURN_UNITS apart, their average length per direction, the current leg, and the wording.
// Pure - no DB. Run with:
//   npx tsx src/lib/momentum-stretches-acceptance-test.ts
import { formatStretchDuration, stretchReadout, summarizeStretches, STRETCH_TURN_UNITS, type HourlyNet } from "@/lib/momentum-stretches";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const H = 3600000;
const T0 = Date.UTC(2026, 11, 1, 0); // hour 0
// rows from (hour, net) pairs
const rows = (...p: [number, number][]): HourlyNet[] => p.map(([h, net]) => ({ t: T0 + h * H, net }));

check("turn is 10u", STRETCH_TURN_UNITS, 10);

// Empty and too-small moves: no direction yet, nothing counted.
check("no rows", summarizeStretches([]), { down: { count: 0, avgMs: null }, up: { count: 0, avgMs: null }, current: null });
check("wiggles under the turn never start a swing", summarizeStretches(rows([0, 4], [1, -6], [2, 5], [3, -3])).current, null);

// Line: 0 -> +12 (h2) -> +2 (h5) -> +15 (h9) -> +4 (h12)
//  rising 12 from the start: an up leg from h0, which is NOT counted (it starts where the rows start).
//  falls 10 to +2 at h5: that first leg ends at the +12 high (h2); down from h2.
//  back up to +15 (13 >= 10) at h9: down swing h2 -> h5 = 3 h, then up from h5.
//  falls to +4 at h12 (11 below +15): up swing h5 -> h9 = 4 h, then down from h9 (current, -11u).
const a = summarizeStretches(rows([0, 6], [2, 6], [5, -10], [7, 4], [9, 9], [12, -11]));
check("down swings: one, 3 hours", a.down, { count: 1, avgMs: 3 * H });
check("up swings: one, 4 hours", a.up, { count: 1, avgMs: 4 * H });
check("current: down since the +15 high at h9, -11u", a.current, { dir: "down", startT: T0 + 9 * H, units: -11 });

// A wiggle smaller than the turn stays inside the leg: +12 -> +5 -> +8 -> -1 is ONE down leg from +12
// (h0) to -1 (h3), and it ends only on the 10u bounce to +9 at h6.
const b = summarizeStretches(rows([0, 12], [1, -7], [2, 3], [3, -9], [6, 10]));
check("small bounce stays inside the down leg: high h0 to low h3", b.down, { count: 1, avgMs: 3 * H });
check("...and the next leg starts at that low", b.current, { dir: "up", startT: T0 + 3 * H, units: 10 });
const b2 = summarizeStretches(rows([0, 12], [1, -7], [2, 3], [3, -9], [6, 10], [8, -10]));
check("then 10u off the +9 high: up swing h3 -> h6", [b2.up, b2.current], [{ count: 1, avgMs: 3 * H }, { dir: "down", startT: T0 + 6 * H, units: -10 }]);

// The first leg (from wherever the rows start) is never counted.
check("first leg not counted", summarizeStretches(rows([0, 15], [5, -12])).up, { count: 0, avgMs: null });

// Exactly the turn counts as a turn.
check("exactly 10u back starts the next leg", summarizeStretches(rows([0, -10], [1, 10])).current?.dir, "up");

// Averages over several legs, unsorted input is sorted first.
const c = summarizeStretches(rows([10, -10], [0, 10], [4, -20], [20, 15], [30, -12]).reverse());
// line: h0 +10, h4 -10, h10 -20, h20 -5, h30 -17
// +10 at once is the uncounted first (up) leg; -10 is 20 below -> down from h0; low -20 at h10; +15 to -5
// -> down leg h0->h10 = 10 h.
// up from h10, high -5 at h20, drops 12 -> up leg h10->h20 = 10 h; current down from h20, -12u.
check("sorted by time first; down 10 h, up 10 h", [c.down, c.up], [{ count: 1, avgMs: 10 * H }, { count: 1, avgMs: 10 * H }]);
check("current down -12u", c.current, { dir: "down", startT: T0 + 20 * H, units: -12 });

// Durations: hours under a day, days (one decimal, trailing .0 dropped) from a day up.
check("hours", [formatStretchDuration(0), formatStretchDuration(H), formatStretchDuration(18 * H), formatStretchDuration(23.4 * H)], ["0 hours", "1 hour", "18 hours", "23 hours"]);
check("days", [formatStretchDuration(24 * H), formatStretchDuration(66.6 * H), formatStretchDuration(72 * H)], ["1 day", "2.8 days", "3 days"]);

// Wording, with real counts and no minimum sample.
const now = T0 + 33 * H;
check("readout", stretchReadout(c, now), {
  averages: "Down swings last about 10 hours (1). Up swings last about 10 hours (1).",
  current: "This down swing is 13 hours in, −12.0u.",
});
check(
  "a direction with no finished swing says so",
  stretchReadout(summarizeStretches(rows([0, 10], [1, 2])), now),
  { averages: "Down swings: none finished yet. Up swings: none finished yet.", current: "This up swing is 1.4 days in, +12.0u." }
);

if (failures) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll momentum-stretches checks passed.");
