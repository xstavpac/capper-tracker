// The Settled view's evenly spaced x axis (momentum.ts evenlySpaced): grading events one step apart,
// values unchanged, a handful of time labels. Pure - no DB, plus a source check of the card's wiring.
// Run with:
//   npx tsx src/lib/momentum-even-acceptance-test.ts
import { readFileSync } from "fs";
import { join } from "path";
import { buildMomentum, evenlySpaced, EVEN_TICK_COUNT, hourLabel, type MomentumEvent } from "@/lib/momentum";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const CT = "America/Chicago";
const at = (iso: string) => new Date(iso + "Z").getTime();
const now = at("2026-12-02T03:00:00");

// One early grade at 2 PM CT, then the evening slate 7:10-8:40 PM CT.
const events: MomentumEvent[] = [
  { t: at("2026-12-01T20:05:00"), d: 0.91 },
  { t: at("2026-12-02T01:10:00"), d: -1 },
  { t: at("2026-12-02T01:40:00"), d: 2.5 },
  { t: at("2026-12-02T02:05:00"), d: -1.1 },
  { t: at("2026-12-02T02:20:00"), d: 0.95 },
  { t: at("2026-12-02T02:40:00"), d: -2 },
];
const base = buildMomentum(events, 0, { now, isToday: true, tz: CT });
const even = evenlySpaced(base, CT);

check("marked even", even.even, true);
check("same number of points (start point + one per grading minute)", even.points.length, base.points.length);
check("x is the index", even.points.map((p) => p.x), base.points.map((_, i) => i));
check("values, changes, real times unchanged", even.points.map((p) => [p.t, p.v, p.change, p.prevT]), base.points.map((p) => [p.t, p.v, p.change, p.prevT]));
check("net, trend, y axis and gradients unchanged", [even.net, even.trend, even.yTicks, even.yDomain, even.lineGreen, even.areaGreen], [base.net, base.trend, base.yTicks, base.yDomain, base.lineGreen, base.areaGreen]);
check("axis runs from the first point to the last, one unit per event", [even.xStart, even.xEnd], [0, base.points.length - 1]);
check("at most EVEN_TICK_COUNT labels", even.xTicks.length <= EVEN_TICK_COUNT, true);
check("labels sit under the first and the last point", [even.xTicks[0].t, even.xTicks[even.xTicks.length - 1].t], [0, base.points.length - 1]);
check("each label is that point's real time", even.xTicks.map((t) => t.label), even.xTicks.map((t) => hourLabel(base.points[t.t].t, CT)));
check("label positions are evenly chosen (7 points -> 0, 2, 3, 5, 6)", even.xTicks.map((t) => t.t), [0, 2, 3, 5, 6]);
// The quiet 2 PM -> 7 PM gap is one step, like any other.
check("the early grade and the next one are one step apart", even.points[2].x! - even.points[1].x!, 1);

// Small series
const one = evenlySpaced(buildMomentum([{ t: at("2026-12-02T01:10:00"), d: 1 }], 0, { now, isToday: true, tz: CT }), CT);
check("one grade: start point + the grade, axis 0..1, two labels", [one.points.length, one.xStart, one.xEnd, one.xTicks.map((t) => t.t)], [2, 0, 1, [0, 1]]);
const empty = buildMomentum([], 0, { now, isToday: true, tz: CT });
check("empty day keeps its real-time axis", evenlySpaced(empty, CT), empty);

// The card: Settled one-day series is evenly spaced; Live and 7D/30D are not; the chart plots x only then.
const card = readFileSync(join(__dirname, "..", "components", "picks", "momentum-card.tsx"), "utf8");
check("card: the one-day Settled series goes through evenlySpaced", /evenlySpaced\(buildMomentum\(/.test(card), true);
check("card: Live and 7D / 30D are not evenly spaced", /evenlySpaced\(buildLiveMomentum|evenlySpaced\(buildDailyMomentum/.test(card), false);
check("card: the x axis plots x only on an even series", /dataKey=\{m\.even \? "x" : "t"\}/.test(card), true);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll even-spacing checks passed.");
