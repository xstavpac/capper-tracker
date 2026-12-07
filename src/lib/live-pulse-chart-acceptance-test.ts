// The Live tab's Picks Pulse chart model (lib/live-pulse-chart.ts): Today, Continuous and Overlay geometry, the
// area fill (no slivers), the smooth curve, the y axis, the slates read from the range, and the status panel's
// numbers. Plus the live / inactive switch's input (computeLivePortfolio inPlay). Pure: no DOM, no database, no network.
// Run: npx tsx src/lib/live-pulse-chart-acceptance-test.ts
import {
  areaPath,
  buildContinuousModel,
  buildOverlayModel,
  buildTodayModel,
  daysLoggedNote,
  lastSlateBefore,
  MIN_FILL_PX,
  minuteOfSlate,
  monotonePath,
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
  const d = monotonePath(px);
  expect("a wide line: its curve closed down to the zero line", areaPath(px, d, 100), d + " L240.0 100.0 L40.0 100.0 Z");
  const thin = [
    { x: 300, y: 40 },
    { x: 300 + MIN_FILL_PX - 0.5, y: 45 },
  ];
  expect("a line narrower than MIN_FILL_PX: no fill (it would draw as a stray vertical bar)", areaPath(thin, monotonePath(thin), 100), null);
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
  const m = buildTodayModel({ points: pts, now: noon + 12 * 60 * M, current: 17.04, from: null, live: false, tz: "America/New_York" })!;
  expect("one grey line through every snapshot (no runs, no dashed joins)", [m.lines.length, m.lines[0].tone, m.lines[0].pts.length], [1, "grey", ts.length]);
  // The card's own pixel mapping at a phone-ish and a desktop width.
  for (const w of [320, 900]) {
    const L = 40;
    const pw = w - L - 14;
    const sx = (x: number) => L + ((x - m.xMin) / (m.xMax - m.xMin)) * pw;
    const px = m.lines[0].pts.map((p) => ({ x: sx(p.x), y: 100 - p.v }));
    const area = areaPath(px, monotonePath(px), 100)!;
    check(w + "px: the fill spans the whole line, from its first point to its last (no fill pieces)", area !== null && area.endsWith(" L" + px[px.length - 1].x.toFixed(1) + " 100.0 L" + px[0].x.toFixed(1) + " 100.0 Z"));
    expect(w + "px: one closed fill shape", (area.match(/Z/g) ?? []).length, 1);
  }
}

console.log("\n########## the inactive number's caption ##########");
expect("Sun Dec 6 final", slateFinalLabel("2026-12-06"), "Sun Dec 6 final");
expect("Sat Nov 28 final", slateFinalLabel("2026-11-28"), "Sat Nov 28 final");

console.log("\n########## the smooth curve never overshoots ##########");
{
  const px = [
    { x: 0, y: 100 },
    { x: 50, y: 20 },
    { x: 100, y: 20 },
    { x: 150, y: 90 },
  ];
  const d = monotonePath(px);
  const nums = d.replace(/[MC]/g, " ").trim().split(/\s+/).map(Number);
  const ys = nums.filter((_, i) => i % 2 === 1);
  check("control points stay inside the data's y range (no invented highs / lows)", Math.min(...ys) >= 20 && Math.max(...ys) <= 100);
  check("a flat stretch stays flat (both controls at y=20 between the two 20s)", d.includes("C66.7 20 83.3 20 100 20"));
  expect("one point: a move only", monotonePath([{ x: 3, y: 4 }]), "M3 4");
  check("passes through every point", px.every((p) => d.includes(p.x + " " + p.y)));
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
    { t: T0 + 30 * M, v: 1.2 },
  ];
  const live = buildTodayModel({ points: pts, now: T0 + 40 * M, current: 1.5, from: null, live: true, tz: CT })!;
  expect("live: the current net is appended at now (the only point added)", live.lines[0].pts.map((p) => [p.t - T0, p.v]), [[0, 0], [5 * M, 0.4], [30 * M, 1.2], [40 * M, 1.5]]);
  expect("live: main tone with the end dot", [live.lines[0].tone, live.lines[0].dot], ["main", true]);
  expect("...one line across the 25-minute hole", live.lines.length, 1);
  check("x axis in the viewer's zone (6PM CT on the 2-hour step)", live.xTicks.some((k) => k.label === "6PM" && k.x === T0));
  const idle = buildTodayModel({ points: pts, now: T0 + 40 * M, current: 1.5, from: null, live: false, tz: CT })!;
  expect("inactive: grey, nothing appended", [idle.lines[0].tone, idle.lines[0].pts.length], ["grey", 3]);
  expect("no points: no model", buildTodayModel({ points: [], now: T0, current: 0, from: null, live: true, tz: CT }), null);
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
const day1: Slate = { day: "2026-12-05", points: [{ t: T0 - 2 * D, v: 0 }, { t: T0 - 2 * D + 60 * M, v: 1 }, { t: T0 - 2 * D + 120 * M, v: 2 }], settled: 2 };
const day2: Slate = { day: "2026-12-06", points: [{ t: T0 - D + 60 * M, v: 0 }, { t: T0 - D + 120 * M, v: -0.5 }, { t: T0 - D + 180 * M, v: -1 }], settled: -1 };
const today: Slate = { day: "2026-12-07", points: [{ t: T0, v: 0 }, { t: T0 + 30 * M, v: 0.3 }], settled: 0.3 };

console.log("\n########## Continuous ##########");
{
  const m = buildContinuousModel({ slates: [day1, day2, today], todayKey: "2026-12-07", now: T0 + 60 * M, current: 0.5, live: true, tz: CT })!;
  expect("each day starts from the previous days' settled results", m.lines.map((l) => [l.pts[0].v, l.pts[l.pts.length - 1].v]), [[0, 2], [2, 1], [1, 1.5]]);
  expect("running total = settled days + today's live net", m.total, 1.5);
  // Active windows: 2 h, 2 h, 1 h (today runs to now) = 5 h; gap = 5% = 15 min.
  expect("dead hours collapsed: day 2 starts right after day 1's window + the gap", m.lines[1].pts[0].x, 120 * M + 15 * M);
  expect("...today after day 2", m.lines[2].pts[0].x, 120 * M + 15 * M + 120 * M + 15 * M);
  expect("x spans only the active windows and the two gaps", m.xMax - m.xMin, 5 * 60 * M + 30 * M);
  expect("a dashed divider between each pair of days, in the gap's middle", m.dividers, [127.5 * M, 262.5 * M]);
  expect("date labels per day", m.dayLabels.map((d) => d.label), ["Sat 12/5", "Sun 12/6", "Mon 12/7"]);
  expect("only the last line carries the end dot", m.lines.map((l) => !!l.dot), [false, false, true]);
  const idle = buildContinuousModel({ slates: [day1, day2], todayKey: "2026-12-07", now: T0, current: 0, live: false, tz: CT })!;
  expect("inactive: grey lines, total = the settled results", [idle.lines.map((l) => l.tone), idle.total], [["grey", "grey"], 1]);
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
