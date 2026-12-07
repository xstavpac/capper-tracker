// The Live line's start window (live-chart-window.ts), and how buildLiveMomentum and buildTodayModel
// (the Live tab's Picks Pulse chart, Today view) use it. Pure - no DB. Run with:
//   npx tsx src/lib/live-chart-window-acceptance-test.ts
import { liveWindowCutoff, windowLivePoints, LIVE_WINDOW_SHARE } from "@/lib/live-chart-window";
import { buildLiveMomentum, floorToHour } from "@/lib/momentum";
import { buildTodayModel } from "@/lib/live-pulse-chart";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const CT = "America/Chicago";
const at = (iso: string) => new Date(iso + "Z").getTime();
const M = 60 * 1000;

// ---- the cutoff: the game time by which a quarter of the day's picks have started
check("share is 25%", LIVE_WINDOW_SHARE, 0.25);
check("no picks -> no cutoff", liveWindowCutoff([]), null);
check("one pick -> its own start", liveWindowCutoff([at("2026-12-01T22:00:00")]), at("2026-12-01T22:00:00"));
{
  // Tonight's shape: 3 early games, then a 6 PM CT wave of many picks.
  const early = [at("2026-12-01T22:00:00"), at("2026-12-01T23:00:00"), at("2026-12-01T23:30:00")];
  const wave = Array.from({ length: 20 }, () => at("2026-12-02T00:00:00"));
  check("3 early + 20 at 00:00Z -> 25% reached at 00:00Z", liveWindowCutoff([...wave, ...early]), at("2026-12-02T00:00:00"));
}
check("4 picks -> the first one's start (ceil(4 x .25) = 1)", liveWindowCutoff([at("2026-12-02T01:00:00"), at("2026-12-02T00:00:00"), at("2026-12-02T02:00:00"), at("2026-12-02T03:00:00")]), at("2026-12-02T00:00:00"));
check("5 picks -> the second (ceil(1.25) = 2)", liveWindowCutoff([1, 2, 3, 4, 5]), 2);
check("non-finite times are ignored", liveWindowCutoff([NaN, 10, 20, 30, 40]), 10);

// ---- windowing the points
const pts = [
  { t: at("2026-12-01T22:00:00"), v: 0 },
  { t: at("2026-12-01T22:30:00"), v: 0.81 },
  { t: at("2026-12-01T23:45:00"), v: -0.28 },
  { t: at("2026-12-02T00:15:00"), v: -5.02 },
  { t: at("2026-12-02T00:20:00"), v: -26.92 },
];
const cut = at("2026-12-02T00:00:00");
check("null cutoff -> whole series, no label", windowLivePoints(pts, null), { points: pts, earlier: null });
check("cutoff after every point (small slate / not reached) -> whole series", windowLivePoints(pts, at("2026-12-02T03:00:00")), { points: pts, earlier: null });
check("cutoff before the first point -> whole series", windowLivePoints(pts, at("2026-12-01T20:00:00")), { points: pts, earlier: null });
check("cutoff on the first point -> whole series", windowLivePoints(pts, pts[0].t), { points: pts, earlier: null });
const w = windowLivePoints(pts, cut);
check("starts at the first point at/after the cutoff, keeping its real value", w.points, pts.slice(3));
check("earlier = the net at the cutoff (last folded point)", w.earlier, -0.28);
check("a point exactly at the cutoff opens the window", windowLivePoints(pts, pts[2].t).points[0], pts[2]);

// ---- Momentum card, Live view
const now = at("2026-12-02T01:00:00");
const lm = buildLiveMomentum(pts, { now, tz: CT, current: -20, from: cut })!;
check("live view: first point is the first in-window point, value not reset", [lm.points[0].t, lm.points[0].v], [pts[3].t, -5.02]);
check("live view: the first point's change starts at 0 (no folded step)", [lm.points[0].change, lm.points[0].prevT], [0, null]);
check("live view: axis starts at that point's hour", lm.xStart, floorToHour(pts[3].t, CT));
check("live view: earlier label value", lm.earlier, -0.28);
check("live view: net is still the last point", lm.net, -26.92);
const lmAll = buildLiveMomentum(pts, { now, tz: CT, current: -20 })!;
check("live view without a window: whole day from the first point, no label", [lmAll.points.length, lmAll.xStart, lmAll.earlier], [5, floorToHour(pts[0].t, CT), null]);
const lmSmall = buildLiveMomentum(pts, { now, tz: CT, from: at("2026-12-02T04:00:00") })!;
check("live view, no point qualifies -> full day", [lmSmall.points.length, lmSmall.earlier], [5, null]);

// ---- Picks Pulse chart (Live tab, Today view): same window, with the "Earlier" label
const todayWin = buildTodayModel({ points: pts, now: pts[4].t + M, current: -26.92, from: cut, live: false, tz: CT })!;
const todayCut = buildTodayModel({ points: pts.slice(3), now: pts[4].t + M, current: -26.92, from: null, live: false, tz: CT })!;
check("pulse chart with a window == drawn from the in-window points alone", todayWin.lines, todayCut.lines);
check("pulse chart with a window: Earlier label value", todayWin.earlier, -0.28);
const todayFull = buildTodayModel({ points: pts, now: pts[4].t + M, current: -26.92, from: null, live: false, tz: CT })!;
check("pulse chart without a window still draws the whole day", [todayFull.lines[0].pts.length, todayFull.earlier], [5, null]);
check("pulse chart with a window draws 2 points", todayWin.lines[0].pts.length, 2);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll live chart window checks passed.");
