// The Live tab's Picks Pulse chart model (lib/live-pulse-chart.ts): Today, Continuous and Overlay geometry, the
// area fill (no slivers), the straight line, idle time cut out (one unbroken line), the y axis, the slates read from the range, and the status panel's
// numbers. Plus the live / inactive switch's input (computeLivePortfolio inPlay). Pure: no DOM, no database, no network.
// Run: npx tsx src/lib/live-pulse-chart-acceptance-test.ts
import {
  areaPath,
  buildContinuousModel,
  buildOverlayModel,
  buildTodayModel,
  busyWindows,
  daysLoggedNote,
  CUT_MS,
  IDLE_GAP_MS,
  lastSlateBefore,
  liveSegments,
  tileCounts,
  MIN_FILL_PX,
  minuteOfSlate,
  linePath,
  niceY,
  pulseStatus,
  slateFinalLabel,
  slateSettled,
  slatesForRange,
  slateWeekday,
  type Slate,
} from "@/lib/live-pulse-chart";
import { computeLivePortfolio, type LivePortfolioRow, type ScoresBySport } from "@/lib/live-portfolio";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const ok = a === e;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : `  got ${a}, expected ${e}`}`);
  if (!ok) failures++;
}
const check = (label: string, pass: boolean) => expect(label, pass, true);

const M = 60_000;
const CT = "America/Chicago";
// 2026-12-06 18:00 CT = 2026-12-07T00:00Z
const T0 = Date.parse("2026-12-07T00:00:00Z");

console.log("\n########## area fill: never a sliver ##########");
{
  const px = [
    { x: 40, y: 50 },
    { x: 140, y: 20 },
    { x: 240, y: 80 },
  ];
  const d = linePath(px);
  expect("a wide line: its path closed down to the zero line", areaPath(px, d, 100), d + " L240.0 100.0 L40.0 100.0 Z");
  const thin = [
    { x: 300, y: 40 },
    { x: 300 + MIN_FILL_PX - 0.5, y: 45 },
  ];
  expect("a line narrower than MIN_FILL_PX: no fill (it would draw as a stray vertical bar)", areaPath(thin, linePath(thin), 100), null);
  expect("one point: no fill", areaPath([{ x: 5, y: 5 }], "M5 5", 100), null);
}

console.log("\n########## the Dec 6 shape: 15-minute history with holes, inactive ##########");
{
  // Before #632 snapshots were every 15 minutes, with holes. Around 2:30-3 PM ET a few points sat between two holes.
  // 2026-12-06 12:00 ET = 17:00Z.
  const noon = Date.parse("2026-12-06T17:00:00Z");
  const q = 15 * M;
  const ts: number[] = [];
  for (let t = noon; t <= noon + 2 * 60 * M; t += q) ts.push(t); // 12:00 - 2:00
  ts.push(noon + 150 * M, noon + 165 * M); // 2:30, 2:45 (between two holes)
  for (let t = noon + 210 * M; t <= noon + 11 * 60 * M; t += q) ts.push(t); // 3:30 - 11:00
  const pts = ts.map((t, i) => ({ t, v: Math.round(Math.sin(i / 4) * 800 + i * 40) / 100 }));
  // The picks' games were on all day (busy), so holes in the data are not idle time.
  const m = buildTodayModel({ points: pts, now: noon + 12 * 60 * M, current: null, busy: [[noon, noon + 11 * 60 * M]], live: false, tz: "America/New_York" })!;
  expect("one grey line through every snapshot (no runs, no dashed joins)", [m.lines.length, m.lines[0].tone, m.lines[0].pts.length, m.breaks.length], [1, "grey", ts.length, 0]);
  // The card's own pixel mapping at a phone-ish and a desktop width.
  for (const w of [320, 900]) {
    const L = 40;
    const pw = w - L - 14;
    const sx = (x: number) => L + ((x - m.xMin) / (m.xMax - m.xMin)) * pw;
    const px = m.lines[0].pts.map((p) => ({ x: sx(p.x), y: 100 - p.v }));
    const area = areaPath(px, linePath(px), 100)!;
    check(w + "px: the fill spans the whole line, from its first point to its last (no fill pieces)", area !== null && area.endsWith(" L" + px[px.length - 1].x.toFixed(1) + " 100.0 L" + px[0].x.toFixed(1) + " 100.0 Z"));
    expect(w + "px: one closed fill shape", (area.match(/Z/g) ?? []).length, 1);
  }
}

console.log("\n########## the inactive number's caption ##########");
expect("Sun Dec 6 final", slateFinalLabel("2026-12-06"), "Sun Dec 6 final");
expect("Sat Nov 28 final", slateFinalLabel("2026-11-28"), "Sat Nov 28 final");

console.log("\n########## straight segments, never smoothed ##########");
{
  const px = [
    { x: 0, y: 100 },
    { x: 50, y: 20 },
    { x: 55, y: 90 },
    { x: 150, y: 90 },
  ];
  expect("one straight segment between each pair of snapshots", linePath(px), "M0 100 L50 20 L55 90 L150 90");
  check("no curve commands (nothing can overshoot a peak)", !/[CQS]/.test(linePath(px)));
  expect("one point: a move only", linePath([{ x: 3, y: 4 }]), "M3 4");
}

console.log("\n########## y axis ##########");
expect("always includes zero, round steps", niceY([1.2, 3.7]), { min: 0, max: 4, ticks: [0, 1, 2, 3, 4] });
expect("both sides", niceY([-2.4, 5.1]), { min: -4, max: 6, ticks: [-4, -2, 0, 2, 4, 6] });
expect("a flat zero line still has a range", niceY([0, 0]).ticks, [-0.5, -0.25, 0, 0.25, 0.5]);
expect("exact multiples are not padded a step", niceY([-2, 4]), { min: -2, max: 4, ticks: [-2, 0, 2, 4] });

console.log("\n########## Today ##########");
{
  const pts = [
    { t: T0, v: 0 },
    { t: T0 + 5 * M, v: 0.4 },
    { t: T0 + 20 * M, v: 1.2 },
  ];
  const live = buildTodayModel({ points: pts, now: T0 + 30 * M, current: 1.5, live: true, tz: CT })!;
  expect("live: the current net is appended at now (the only point added)", live.lines[0].pts.map((p) => [p.t - T0, p.v]), [[0, 0], [5 * M, 0.4], [20 * M, 1.2], [30 * M, 1.5]]);
  expect("live: main tone with the end dot", [live.lines[0].tone, live.lines[0].dot], ["main", true]);
  check("x axis in the viewer's zone (6PM CT on the 2-hour step)", live.xTicks.some((k) => k.label === "6PM" && k.x === T0));
  const idle = buildTodayModel({ points: pts, now: T0 + 90 * M, current: 1.2, live: false, tz: CT })!;
  expect("inactive: grey, nothing appended when the value stands", [idle.lines[0].tone, idle.lines[0].pts.length], ["grey", 3]);
  const stepped = buildTodayModel({ points: pts, now: T0 + 90 * M, current: 1.5, live: false, tz: CT })!;
  expect("inactive, the number moved (a final): the line ends on it, one tick on, no flat tail to now", stepped.lines[0].pts.map((p) => [p.t - T0, p.v]).slice(-1), [[25 * M, 1.5]]);
  const held = buildTodayModel({ points: pts, now: T0 + 30 * M, current: null, live: true, tz: CT })!;
  expect("score delayed: the line holds its last value and stays in color", [held.lines[0].tone, held.lines[0].pts.map((p) => p.v)], ["main", [0, 0.4, 1.2]]);
  expect("no points: no model", buildTodayModel({ points: [], now: T0, current: 0, live: true, tz: CT }), null);
}

console.log("\n########## idle time: noon game, 4 hours of nothing, evening slate ##########");
{
  const noon = Date.parse("2026-12-07T18:00:00Z"); // 12:00 CT
  const evening = noon + 6.5 * 60 * M; // 6:30 PM CT
  const run = (from: number, values: number[], on = true) => values.map((v, i) => ({ t: from + i * 5 * M, v, on }));
  const points = [
    ...run(noon - 60 * M, [0, 0, 0], false), // before the first game: nothing live
    ...run(noon, [0, -1, 1.03, -1, -0.49, 2.21]),
    ...run(noon + 30 * M, Array(70).fill(2.21), false), // finals in, evening not started: the cron's flat rows
    ...run(evening, [2.21, 3, 1.5]),
  ];
  const m = buildTodayModel({ points, now: evening + 15 * M, current: 1.5, live: true, tz: CT })!;
  expect("one unbroken line, one cut marked on the axis", [m.lines.length, m.breaks.length], [1, 1]);
  const line = m.lines[0].pts;
  expect("the line starts at the first live moment, not before it", line[0].t, noon);
  expect("the cut knows how long the idle stretch was (no label is drawn)", [m.breaks[0].ms / M, Object.keys(m.breaks[0])], [365, ["x", "ms"]]);
  const k = line.findIndex((p) => p.t === evening);
  check("the line joins straight across the cut: one snapshot step from the noon game's last point to the evening's first", k === 6 && line[k].x - line[k - 1].x === CUT_MS && line[k - 1].x < m.breaks[0].x && line[k].x > m.breaks[0].x);
  check("the idle hours are gone from the axis", m.xMax - m.xMin < 3 * 60 * M);
  expect("real swings keep their full height", line.slice(0, 6).map((p) => p.v), [0, -1, 1.03, -1, -0.49, 2.21]);
  check("time labels belong to their own stretch", m.xTicks.every((t) => (t.x < m.breaks[0].x ? /12(:\d\d)?PM|1PM/.test(t.label) : /[6-9](:\d\d)?PM/.test(t.label))));
  expect("a 40-minute pause is not idle", liveSegments([{ t: noon, v: 0 }, { t: noon + 40 * M, v: 0 }]).length, 1);
  expect("...nor is a pause of exactly IDLE_GAP_MS", liveSegments([{ t: noon, v: 0 }, { t: noon + IDLE_GAP_MS, v: 0 }]).length, 1);
  expect("...a longer one is", liveSegments([{ t: noon, v: 0 }, { t: noon + IDLE_GAP_MS + M, v: 0 }]).length, 2);
  // 5:20 PM: early games final; 6:02 PM: the evening slate. 40 quiet minutes, kept with their real values.
  const quiet = [
    ...run(noon, [0, -1, -2]),
    ...run(noon + 15 * M, [-2, -2, -2, -2, -2, -2, -2, -2], false),
    ...run(noon + 55 * M, [-1.5, -3]),
  ];
  const q = buildTodayModel({ points: quiet, now: noon + 60 * M, current: -3, live: true, tz: CT })!;
  expect("40 quiet minutes: one line on a plain clock axis, no cut", [q.lines.length, q.breaks.length, q.lines[0].pts.length], [1, 0, quiet.length]);
  check("...the quiet stretch stays flat (no diagonal across it)", q.lines[0].pts.slice(2, 11).every((p) => p.v === -2));
  expect("busy windows merge overlapping games and stop at now", busyWindows([{ sportKey: "icehockey_nhl", gameTimeIso: new Date(noon).toISOString() }, { sportKey: "basketball_nba", gameTimeIso: new Date(noon + 60 * M).toISOString() }, { sportKey: null, gameTimeIso: new Date(noon).toISOString() }], noon + 90 * M), [[noon, noon + 90 * M]]);
}

console.log("\n########## tiles count a final that isn't graded yet ##########");
{
  const counts = { winning: 1, losing: 0, tied: 0, pending: 102, awaitingGrade: 8, settled: 0 };
  expect("awaiting wins / losses / pushes join Winning / Losing / tied; awaiting grade stays", tileCounts(counts, { won: 5, lost: 1, push: 0 }), { ...counts, winning: 6, losing: 1 });
}

console.log("\n########## slates from the range read ##########");
{
  expect("settled = the final row (source 4) when there is one", slateSettled([[1, 100], [2, 250], [3, 240]], 2), 2.5);
  expect("...else the last row", slateSettled([[1, 100], [2, 250], [3, 240]], null), 2.4);
  const range = [
    { day: "2026-12-05", finalAt: null, rows: [[T0 - 48 * 60 * M, 0], [T0 - 47 * 60 * M, 120]] as [number, number][] },
    { day: "2026-12-06", finalAt: null, rows: [] as [number, number][] },
    { day: "2026-12-07", finalAt: null, rows: [[T0, 10]] as [number, number][] },
  ];
  const own = [{ t: T0, v: 0.1 }, { t: T0 + 5 * M, v: 0.5 }];
  const s = slatesForRange(range, "2026-12-07", own, 0.7);
  expect("empty slates dropped; today replaced by the page's own points", s.map((x) => [x.day, x.points.length, x.settled]), [["2026-12-05", 2, 1.2], ["2026-12-07", 2, 0.7]]);
  expect("partial history note", daysLoggedNote(s.length), "2 of 3 days logged");
  expect("three days: no note", daysLoggedNote(3), null);
  expect("the last slate before today", lastSlateBefore(range, "2026-12-07")?.day, "2026-12-05");
  expect("nothing before today", lastSlateBefore([range[2]], "2026-12-07"), null);
  expect("weekday of a slate date (calendar, no zone)", slateWeekday("2026-12-06"), "Sun");
}

const D = 24 * 60 * M;
// Day 1 (Sat 12/05): 18:00-20:00 CT, settles +2.00. Day 2 (Sun 12/06): 19:00-21:00 CT, settles -1.00. Today: 18:00-19:00, live +0.50.
// A point every 20 minutes from `from`.
const every20 = (from: number, values: number[]) => values.map((v, i) => ({ t: from + i * 20 * M, v }));
const day1: Slate = { day: "2026-12-05", points: every20(T0 - 2 * D, [0, 0.3, 0.6, 1, 1.4, 1.7, 2]), settled: 2 };
const day2: Slate = { day: "2026-12-06", points: every20(T0 - D + 60 * M, [0, -0.2, -0.3, -0.5, -0.6, -0.8, -1]), settled: -1 };
const today: Slate = { day: "2026-12-07", points: every20(T0, [0, 0.1, 0.2, 0.3]), settled: 0.3 };

console.log("\n########## Continuous ##########");
{
  const m = buildContinuousModel({ slates: [day1, day2, today], todayKey: "2026-12-07", now: T0 + 60 * M, current: 0.5, live: true, tz: CT })!;
  expect("one unbroken line across the three days", [m.lines.length, m.lines[0].pts.length], [1, 18]);
  const pts = m.lines[0].pts;
  expect("each day starts from the previous days' settled results", [[pts[0].v, pts[6].v], [pts[7].v, pts[13].v], [pts[14].v, pts[17].v]], [[0, 2], [2, 1], [1, 1.5]]);
  expect("running total = settled days + today's live net", m.total, 1.5);
  // Live windows: 2 h, 2 h, 1 h (today runs to now); a cut is one snapshot step.
  expect("the nights are cut out: day 2 starts one step after day 1 ends", pts[7].x - m.xMin, 125 * M);
  expect("...today one step after day 2", pts[14].x - m.xMin, 250 * M);
  expect("x spans only the live windows and the two cuts", m.xMax - m.xMin, 310 * M);
  expect("a day divider in each overnight cut", m.dividers.map((x) => x - m.xMin), [122.5 * M, 247.5 * M]);
  expect("...each cut knows its idle time", m.breaks.map((b) => b.ms / (60 * M)), [23, 21]);
  expect("date labels per day", m.dayLabels.map((d) => d.label), ["Sat 12/5", "Sun 12/6", "Mon 12/7"]);
  check("the line carries the end dot", m.lines[0].dot === true);
  const idle = buildContinuousModel({ slates: [day1, day2], todayKey: "2026-12-07", now: T0, current: 0, live: false, tz: CT })!;
  expect("inactive: one grey line, total = the settled results", [idle.lines.map((l) => l.tone), idle.total], [["grey"], 1]);
  expect("no slates: no model", buildContinuousModel({ slates: [], todayKey: "2026-12-07", now: T0, current: 0, live: true, tz: CT }), null);
}

console.log("\n########## Overlay ##########");
{
  const m = buildOverlayModel({ slates: [day1, day2, today], todayKey: "2026-12-07", now: T0 + 60 * M, current: 0.5, live: true, tz: CT })!;
  expect("x = minutes since 4 AM local: 6 PM is 840", minuteOfSlate(T0, CT), 840);
  expect("days aligned by time of day (each line starts at its own clock time)", m.lines.map((l) => l.pts[0].x), [840, 900, 840]);
  expect("values are each day's own net (no carry)", m.lines.map((l) => l.pts[l.pts.length - 1].v), [2, -1, 0.5]);
  expect("earlier days are thin grey lines labelled at their ends", m.lines.map((l) => [l.tone, l.endLabel ?? null]), [["ghost", "Sat +2.0u"], ["ghost", "Sun −1.0u"], ["main", null]]);
  expect("x spans the union of active minutes only (6 PM to 9 PM)", [m.xMin, m.xMax], [840, 1020]);
  expect("hour ticks in the viewer's zone", m.xTicks.map((k) => k.label), ["6PM", "8PM"]);
  expect("no cut when the days' live times overlap", m.breaks.length, 0);
  // Day 1: 6-7 PM; today: 10:20-11 PM. The 3h20m with nothing live on either day is cut out.
  const split = buildOverlayModel({
    slates: [
      { day: "2026-12-06", points: every20(T0 - D, [0, 1, 2, 2.5]), settled: 2.5 },
      { day: "2026-12-07", points: every20(T0 + 260 * M, [0, -1, -2]), settled: -2 },
    ],
    todayKey: "2026-12-07",
    now: T0 + 300 * M,
    current: -2,
    live: true,
    tz: CT,
  })!;
  expect("an hour-plus with no day live is cut out of the clock axis (one tick)", [split.breaks.length, split.breaks[0].ms / M], [1, 200]);
  expect("...the evening line starts one step after the earlier one ends", split.lines[1].pts[0].x - split.xMin, 65);
  check("...each day is still one line", split.lines.length === 2 && split.lines.every((l) => l.pts.length >= 3));
  const late = buildOverlayModel({ slates: [{ day: "2026-12-06", points: [{ t: T0 + 5 * 60 * M, v: 1 }], settled: 1 }], todayKey: "2026-12-07", now: T0, current: 0, live: false, tz: CT })!;
  expect("a game past midnight stays on its night (11 PM CT -> 1140)", late.lines[0].pts[0].x, 1140);
}

console.log("\n########## status panel ##########");
{
  const s = pulseStatus({ winning: 3, losing: 1, tied: 2, pending: 4, awaitingGrade: 1, settled: 5 });
  expect("LIVE PICKS = winning + losing + pending", s.live, 8);
  expect("Of decided leaves pending (and tied) out: 75 / 25", [s.winPct, s.losePct], [75, 25]);
  expect("split bar shares of the live picks", s.bar, { winning: 37.5, losing: 12.5, pending: 50 });
  expect("nothing decided: no percentages", [pulseStatus({ winning: 0, losing: 0, tied: 0, pending: 3, awaitingGrade: 0, settled: 0 }).winPct], [null]);
  const odd = pulseStatus({ winning: 1, losing: 2, tied: 0, pending: 0, awaitingGrade: 0, settled: 0 });
  expect("rounded percentages still add to 100", [odd.winPct, odd.losePct], [33, 67]);
  expect("nothing live: empty bar", pulseStatus({ winning: 0, losing: 0, tied: 1, pending: 0, awaitingGrade: 2, settled: 4 }).bar, { winning: 0, losing: 0, pending: 0 });
}

console.log("\n########## live / inactive: computeLivePortfolio inPlay ##########");
{
  const NOW = new Date("2026-12-01T22:00:00Z");
  const NBA = "basketball_nba";
  const iso = (min: number) => new Date(NOW.getTime() + min * M).toISOString();
  const row = (id: string, gameTimeIso: string, status = "PENDING", netUnits: number | null = null): LivePortfolioRow => ({
    id,
    units: 1,
    odds: -110,
    betType: "MONEYLINE",
    line: null,
    sportKey: NBA,
    homeTeam: "Los Angeles Lakers",
    awayTeam: "Boston Celtics",
    gameTimeIso,
    gameNumber: null,
    status,
    netUnits,
    spec: { betType: "MONEYLINE", period: "FULL_GAME", line: null, side: "HOME", totalSide: null, nrfi: null },
  });
  const g = (status: string) => ({ id: "g", homeTeam: "Los Angeles Lakers", awayTeam: "Boston Celtics", status, scores: [{ name: "Los Angeles Lakers", score: "50" }, { name: "Boston Celtics", score: "40" }], commenceTime: iso(-60), inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: NOW.toISOString() });
  const inPlay = (rows: LivePortfolioRow[], scores: ScoresBySport) => computeLivePortfolio(rows, scores, NOW).inPlay;
  expect("a live game: live", inPlay([row("a", iso(-60))], { [NBA]: [g("live") as never] }), 1);
  expect("started, scores not loaded yet: still live (no flash to inactive)", inPlay([row("a", iso(-60))], {}), 1);
  expect("final, not graded: inactive", inPlay([row("a", iso(-60))], { [NBA]: [g("final") as never] }), 0);
  expect("not started yet: inactive", inPlay([row("a", iso(60))], {}), 0);
  expect("graded: inactive", inPlay([row("a", iso(-600), "WIN", 0.91)], {}), 0);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
process.exit(0);
