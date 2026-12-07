// Picks Pulse on the Live tab (components/live/live-pulse-chart.tsx): the chart's geometry and the status
// panel's numbers. Pure and client-safe: no DOM, no network.
//
// Three views, all built into one ChartModel (x in "plot units", y in net units) the card draws:
//   Today      - today's live line (lib/live-points.ts points: the server's live_snapshots rows plus this
//                tab's own), started at liveWindowCutoff with the folded net as "Earlier: +X.XXu".
//   Continuous - the last 3 slates side by side, each starting from the previous slate's settled result
//                (its final row, source 4, else its last row), so the line is one running total.
//   Overlay    - the same slates aligned by time of day; earlier slates as thin grey lines.
// Dead hours are collapsed: each slate occupies only its active window (first point to last point).
// Points are never invented: the only point added is the live net right now, at `now`, while games are live
// (the header's own number). Consecutive points are always joined by the one solid line, however far apart.
import type { LivePoint } from "@/lib/live-points";
import { windowLivePoints } from "@/lib/live-chart-window";
import { localParts, xTicksFor } from "@/lib/momentum";

export type SlateRows = { day: string; finalAt: number | null; rows: [number, number][] };

// A line narrower than this (CSS px) gets no area fill: a fill that thin draws as a stray vertical bar.
export const MIN_FILL_PX = 6;
// The 3D view: today and the 2 slates before it (the API's MAX_RANGE_SLATES).
export const RANGE_SLATES = 3;
// Shortest active window a slate is drawn with, so a single point still has room.
const MIN_WINDOW_MS = 30 * 60 * 1000;
// The Today view's shortest x span.
const MIN_TODAY_SPAN_MS = 2 * 60 * 60 * 1000;
// The overlay's x unit is minutes since 4 AM local (the slate rolls over at 4 AM, so a late game stays on its night).
const DAY_START_HOUR = 4;

const round2 = (n: number) => Math.round(n * 100) / 100;

export type XPoint = { x: number; t: number; v: number };
export type ChartLine = {
  key: string;
  pts: XPoint[];
  // main: green / red by sign; grey: an inactive main line; ghost: an earlier slate on the overlay.
  tone: "main" | "grey" | "ghost";
  endLabel?: string;
  // Draw the solid dot at the line's last point.
  dot?: boolean;
};
export type ChartModel = {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  yTicks: number[];
  xTicks: { x: number; label: string }[];
  // Continuous: a dashed vertical line between two slates, and each slate's date label over its window.
  dividers: number[];
  dayLabels: { x: number; label: string }[];
  lines: ChartLine[];
  // Today: the net when the line starts (folded early part of the day), or null.
  earlier: number | null;
};

// ---- y axis -------------------------------------------------------------------------------------

const STEPS = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

// About four ticks on round numbers, always including 0 in the range.
export function niceY(values: number[]): { min: number; max: number; ticks: number[] } {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi - lo < 1) {
    lo = Math.min(lo, -0.5);
    hi = Math.max(hi, 0.5);
  }
  const step = STEPS.find((s) => (hi - lo) / s <= 4) ?? STEPS[STEPS.length - 1];
  const min = Math.floor(lo / step + 1e-9) * step;
  const max = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + 1e-9; v += step) ticks.push(round2(v));
  return { min, max, ticks };
}

// ---- the curve and its fill ---------------------------------------------------------------------

const r1 = (n: number) => Math.round(n * 10) / 10;

// A smooth path through pixel points that never overshoots them (monotone cubic, Fritsch-Carlson): a value
// between two snapshots stays between their values, so the curve invents no highs or lows.
export function monotonePath(p: { x: number; y: number }[]): string {
  const n = p.length;
  if (n === 0) return "";
  if (n === 1) return "M" + r1(p[0].x) + " " + r1(p[0].y);
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = p[i + 1].x - p[i].x;
    m.push(dx > 0 ? (p[i + 1].y - p[i].y) / dx : 0);
  }
  const t: number[] = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = "M" + r1(p[0].x) + " " + r1(p[0].y);
  for (let i = 0; i < n - 1; i++) {
    const dx = p[i + 1].x - p[i].x;
    d +=
      " C" + r1(p[i].x + dx / 3) + " " + r1(p[i].y + (t[i] * dx) / 3) +
      " " + r1(p[i + 1].x - dx / 3) + " " + r1(p[i + 1].y - (t[i + 1] * dx) / 3) +
      " " + r1(p[i + 1].x) + " " + r1(p[i + 1].y);
  }
  return d;
}

// The area between a line (its monotone path `d` through pixel points `p`) and the zero line at y0, or null
// when there is nothing to fill: fewer than two points, or a line narrower than MIN_FILL_PX (a sliver).
export function areaPath(p: { x: number; y: number }[], d: string, y0: number): string | null {
  if (p.length < 2) return null;
  const a = p[0].x;
  const b = p[p.length - 1].x;
  if (!(b - a >= MIN_FILL_PX)) return null;
  return d + " L" + b.toFixed(1) + " " + y0.toFixed(1) + " L" + a.toFixed(1) + " " + y0.toFixed(1) + " Z";
}

// ---- Today --------------------------------------------------------------------------------------

export type TodayInput = {
  points: LivePoint[];
  now: number;
  // The live net right now (portfolio.netUnits): appended at `now` while games are live.
  current: number;
  // liveWindowCutoff (LivePortfolioCtx.chartFrom), or null for the whole series.
  from: number | null;
  live: boolean;
  tz: string;
};

// One slate's line on a real-time x axis, or null with no point. Inactive: the slate's own points, grey.
export function buildTodayModel(input: TodayInput): ChartModel | null {
  const { points: w, earlier } = windowLivePoints(input.points, input.from);
  if (w.length === 0) return null;
  const pts: XPoint[] = w.map((p) => ({ x: p.t, t: p.t, v: round2(p.v) }));
  if (input.live) withCurrent(pts, input.now, input.current, (t) => t);
  const xMin = pts[0].x;
  const xMax = Math.max(pts[pts.length - 1].x, xMin + MIN_TODAY_SPAN_MS);
  const y = niceY(pts.map((p) => p.v));
  return {
    xMin,
    xMax,
    yMin: y.min,
    yMax: y.max,
    yTicks: y.ticks,
    xTicks: xTicksFor(xMin, xMax, input.tz).map((k) => ({ x: k.t, label: k.label })),
    dividers: [],
    dayLabels: [],
    lines: [{ key: "today", pts, tone: input.live ? "main" : "grey", dot: true }],
    earlier,
  };
}

// The live net right now as the line's last point (replacing a point stamped at the same instant or later).
function withCurrent(pts: XPoint[], now: number, current: number, toX: (t: number) => number) {
  const last = pts[pts.length - 1];
  const v = round2(current);
  if (now <= last.t) {
    last.v = v;
    return;
  }
  pts.push({ x: toX(now), t: now, v });
}

// ---- 3 days -------------------------------------------------------------------------------------

export type Slate = { day: string; points: LivePoint[]; settled: number };

// A slate's settled result: its final row (source 4, `finalAt`), else its last row; in units.
export function slateSettled(rows: [number, number][], finalAt: number | null): number {
  if (rows.length === 0) return 0;
  const fin = finalAt === null ? undefined : rows.find(([t]) => t === finalAt);
  return (fin ?? rows[rows.length - 1])[1] / 100;
}

// The range read's slates (oldest first) with today's replaced by the page's own live points when it has
// any (they include this tab's points, newer than the server's). Slates with no point are dropped.
export function slatesForRange(range: SlateRows[], todayKey: string, todayPoints: LivePoint[], todayNet: number | null): Slate[] {
  const out: Slate[] = [];
  for (const s of range) {
    if (s.day > todayKey) continue;
    if (s.day === todayKey && todayPoints.length > 0) continue;
    if (s.rows.length === 0) continue;
    out.push({ day: s.day, points: s.rows.map(([t, c]) => ({ t, v: c / 100 })), settled: slateSettled(s.rows, s.finalAt) });
  }
  if (todayPoints.length > 0) out.push({ day: todayKey, points: todayPoints, settled: todayNet ?? todayPoints[todayPoints.length - 1].v });
  out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return out.slice(-RANGE_SLATES);
}

// The most recent slate before today with points (the inactive card's fallback line), or null.
export function lastSlateBefore(range: SlateRows[], todayKey: string): Slate | null {
  const s = slatesForRange(range, todayKey, [], null).filter((x) => x.day < todayKey);
  return s.length > 0 ? s[s.length - 1] : null;
}

// "2 of 3 days logged" when fewer than three slates have data.
export function daysLoggedNote(n: number): string | null {
  return n < RANGE_SLATES ? n + " of " + RANGE_SLATES + " days logged" : null;
}

// "Sun" / "Sun 12/6" for a slate's date key (a calendar date, not an instant: no time zone).
export function slateWeekday(day: string): string {
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}
export function slateDateLabel(day: string): string {
  const [, m, d] = day.split("-").map(Number);
  return slateWeekday(day) + " " + m + "/" + d;
}
// "Sun Dec 6 final": under the inactive card's number when it is that slate's settled result.
export function slateFinalLabel(day: string): string {
  const month = new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  return slateWeekday(day) + " " + month + " " + Number(day.split("-")[2]) + " final";
}

const signed1 = (v: number) => (v > 0.05 ? "+" : v < -0.05 ? "−" : "") + Math.abs(v).toFixed(1) + "u";

export type RangeInput = { slates: Slate[]; todayKey: string; now: number; current: number; live: boolean; tz: string };

// Continuous: slates side by side on a compressed time axis (each takes only its active window, with a small
// gap between), each slate's values lifted by the settled results of the slates before it. `total` is the
// running total at the end: the earlier slates' settled results plus today's (or the last slate's) net.
export function buildContinuousModel(input: RangeInput): (ChartModel & { total: number }) | null {
  const { slates } = input;
  if (slates.length === 0) return null;
  const windows = slates.map((s) => {
    const a = s.points[0].t;
    let b = s.points[s.points.length - 1].t;
    if (s.day === input.todayKey && input.live) b = Math.max(b, input.now);
    return { a, b: Math.max(b, a + MIN_WINDOW_MS) };
  });
  const active = windows.reduce((sum, w) => sum + (w.b - w.a), 0);
  const gap = active * 0.05;
  const lines: ChartLine[] = [];
  const dividers: number[] = [];
  const dayLabels: { x: number; label: string }[] = [];
  let offset = 0;
  let base = 0;
  slates.forEach((s, i) => {
    const w = windows[i];
    if (i > 0) {
      dividers.push(offset - gap / 2);
    }
    const toX = (t: number) => offset + (t - w.a);
    const pts: XPoint[] = s.points.map((p) => ({ x: toX(p.t), t: p.t, v: round2(base + p.v) }));
    const isToday = s.day === input.todayKey;
    if (isToday && input.live) withCurrent(pts, input.now, base + input.current, toX);
    lines.push({ key: s.day, pts, tone: input.live ? "main" : "grey", dot: i === slates.length - 1 });
    dayLabels.push({ x: offset + (w.b - w.a) / 2, label: slateDateLabel(s.day) });
    const end = isToday && input.live ? input.current : s.settled;
    base = round2(base + end);
    offset += w.b - w.a + gap;
  });
  const y = niceY(lines.flatMap((l) => l.pts.map((p) => p.v)));
  return {
    xMin: 0,
    xMax: offset - gap,
    yMin: y.min,
    yMax: y.max,
    yTicks: y.ticks,
    xTicks: [],
    dividers,
    dayLabels,
    lines,
    earlier: null,
    total: base,
  };
}

// Minutes since DAY_START_HOUR local: the overlay's x.
export function minuteOfSlate(t: number, tz: string): number {
  const l = localParts(t, tz);
  return ((l.hour - DAY_START_HOUR + 24) % 24) * 60 + l.minute + l.second / 60;
}

function hourText(h: number): string {
  return (h % 12 || 12) + (h >= 12 ? "PM" : "AM");
}

// Overlay: every slate on one time-of-day axis (from its first to its last active minute across the slates).
// Today in green / red (grey when inactive), earlier slates as thin grey lines labelled at their ends.
export function buildOverlayModel(input: RangeInput): ChartModel | null {
  const { slates } = input;
  if (slates.length === 0) return null;
  const lines: ChartLine[] = slates.map((s, i) => {
    const isToday = s.day === input.todayKey;
    const pts: XPoint[] = s.points.map((p) => ({ x: minuteOfSlate(p.t, input.tz), t: p.t, v: round2(p.v) }));
    if (isToday && input.live) withCurrent(pts, input.now, input.current, (t) => minuteOfSlate(t, input.tz));
    const main = isToday || i === slates.length - 1;
    return main
      ? { key: s.day, pts, tone: input.live ? "main" : "grey", dot: true }
      : { key: s.day, pts, tone: "ghost", endLabel: slateWeekday(s.day) + " " + signed1(s.settled) };
  });
  const xs = lines.flatMap((l) => l.pts.map((p) => p.x));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs, xMin + 120);
  const span = (xMax - xMin) / 60;
  const step = span <= 8 ? 2 : span <= 16 ? 4 : 6;
  const xTicks: { x: number; label: string }[] = [];
  for (let m = Math.ceil(xMin / 60) * 60; m <= xMax; m += 60) {
    const h = (m / 60 + DAY_START_HOUR) % 24;
    if (h % step === 0) xTicks.push({ x: m, label: hourText(h) });
  }
  const y = niceY(lines.flatMap((l) => l.pts.map((p) => p.v)));
  return { xMin, xMax, yMin: y.min, yMax: y.max, yTicks: y.ticks, xTicks, dividers: [], dayLabels: [], lines, earlier: null };
}

// ---- status panel -------------------------------------------------------------------------------

export type PulseCounts = { winning: number; losing: number; tied: number; pending: number; awaitingGrade: number; settled: number };
export type PulseStatus = {
  // LIVE PICKS: winning + losing + pending (tied and awaiting grade have their own lines).
  live: number;
  // The split bar's shares of `live`, in percent (0 each with nothing live).
  bar: { winning: number; losing: number; pending: number };
  // Of decided (winning + losing; pending excluded): null with nothing decided. They add to 100.
  winPct: number | null;
  losePct: number | null;
};

export function pulseStatus(c: PulseCounts): PulseStatus {
  const live = c.winning + c.losing + c.pending;
  const share = (n: number) => (live === 0 ? 0 : Math.round((n / live) * 1000) / 10);
  const decided = c.winning + c.losing;
  const winPct = decided === 0 ? null : Math.round((c.winning / decided) * 100);
  return {
    live,
    bar: { winning: share(c.winning), losing: share(c.losing), pending: share(c.pending) },
    winPct,
    losePct: winPct === null ? null : 100 - winPct,
  };
}

// "+3.73u" / "−1.20u" / "0.00u"
export function unitsLabel(v: number): string {
  return (v > 0.005 ? "+" : v < -0.005 ? "−" : "") + Math.abs(v).toFixed(2) + "u";
}
