// Market Pulse on the Live tab (components/live/live-pulse-chart.tsx): the chart's geometry and the status
// panel's numbers. Pure and client-safe: no DOM, no network.
//
// Three views, all built into one ChartModel (x in "plot units", y in net units) the card draws:
//   Today      - today's live line (lib/live-points.ts points), from the first live moment.
//   Continuous - the last 3 slates side by side, each starting from the previous slate's settled result
//                (its final row, source 4, else its last row), so the line is one running total.
//   Overlay    - the same slates aligned by time of day; earlier slates as thin grey lines.
//
// Idle time is cut out of the axis (display only), the way a stock chart skips the night: a stretch longer than
// IDLE_GAP_MS with no pick live is removed and the line joins straight across it, so every view reads as one
// unbroken line. The card draws no mark at a cut; `breaks` records where each is. A shorter quiet stretch is not
// idle: it stays on the axis and the line runs through its real (flat) values. A point is live when something
// was winning, losing or tied, when its value moved, or while one of today's picks' games was due to be on.
// Lines are straight segments between snapshots (no curve smoothing, which could overshoot a peak), so a game
// going final still shows as a jump. Points are never invented: the only point added is the page's current net
// (the header's own number).
import { SNAPSHOT_STEP_MS, type LivePoint, type SnapshotRow } from "@/lib/live-points";
import { localParts, xTicksFor } from "@/lib/momentum";
import { addDaysToDateKey } from "@/lib/dates";

export type SlateRows = { day: string; finalAt: number | null; rows: SnapshotRow[] };

// A line narrower than this (CSS px) gets no area fill: a fill that thin draws as a stray vertical bar.
export const MIN_FILL_PX = 6;
// The 3D view: today and the 2 slates before it (the API's MAX_RANGE_SLATES).
export const RANGE_SLATES = 3;
// A quiet stretch longer than this is cut out of the axis; a shorter one is drawn through.
export const IDLE_GAP_MS = 60 * 60 * 1000;
// A cut's width on the axis: one snapshot step, so the line across it reads as the next sample.
export const CUT_MS = SNAPSHOT_STEP_MS;
// Shortest active window a slate is drawn with on the 3-day view.
const MIN_WINDOW_MS = 30 * 60 * 1000;
// The Today view's shortest x span.
const MIN_TODAY_SPAN_MS = 2 * 60 * 60 * 1000;
// The overlay's x unit is minutes since 4 AM local (the slate rolls over at 4 AM, so a late game stays on its night).
const DAY_START_HOUR = 4;

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---- idle time ----------------------------------------------------------------------------------

// Stretches during which a game was due to be on, merged and in order.
export type Busy = [number, number][];

const HOUR = 60 * 60 * 1000;
// About how long a game runs, by sport.
const GAME_MS: Record<string, number> = {
  americanfootball_nfl: 3.25 * HOUR,
  americanfootball_ncaaf: 3.5 * HOUR,
  baseball_mlb: 3 * HOUR,
  basketball_nba: 2.5 * HOUR,
  icehockey_nhl: 2.75 * HOUR,
};
const DEFAULT_GAME_MS = 2.25 * HOUR;

export function busyWindows(rows: { sportKey: string | null; gameTimeIso: string }[], now: number): Busy {
  const spans = rows
    .flatMap((r): Busy => {
      const a = Date.parse(r.gameTimeIso);
      if (!r.sportKey || !Number.isFinite(a) || a > now) return [];
      return [[a, Math.min(now, a + (GAME_MS[r.sportKey] ?? DEFAULT_GAME_MS))]];
    })
    .sort((x, y) => x[0] - y[0]);
  const out: Busy = [];
  for (const [a, b] of spans) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// The line's live stretches, oldest first: each runs from a live point to the last live point before the next
// idle stretch, with every point in between (a short quiet spell keeps its real values). With nothing live at
// all, the last point alone.
export function liveSegments(points: LivePoint[], busy: Busy = []): LivePoint[][] {
  if (points.length === 0) return [];
  const inBusy = (t: number) => busy.some(([a, b]) => t >= a && t <= b);
  const active: number[] = [];
  points.forEach((p, i) => {
    if (p.on !== false || (i > 0 && Math.round(p.v * 100) !== Math.round(points[i - 1].v * 100)) || inBusy(p.t)) active.push(i);
  });
  if (active.length === 0) return [[points[points.length - 1]]];
  const out: LivePoint[][] = [];
  let start = active[0];
  for (let k = 1; k < active.length; k++) {
    const a = points[active[k - 1]].t;
    const b = points[active[k]].t;
    // A hole in the data while a game was on is not idle time.
    if (b - a > IDLE_GAP_MS && !busy.some(([x, y]) => x <= a && y >= b)) {
      out.push(points.slice(start, active[k - 1] + 1));
      start = active[k];
    }
  }
  out.push(points.slice(start, active[active.length - 1] + 1));
  return out;
}

// ---- the model ----------------------------------------------------------------------------------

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
  // Continuous: a short dashed mark between two slates' date labels, and each slate's date label over its window.
  dividers: number[];
  dayLabels: { x: number; label: string }[];
  // Idle time cut out of the axis: where the axis skips and how long it skipped (not drawn; kept for the tests
  // and for a future tap-to-see-the-time).
  breaks: { x: number; ms: number }[];
  lines: ChartLine[];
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

// ---- the line and its fill ----------------------------------------------------------------------

const r1 = (n: number) => Math.round(n * 10) / 10;

// Straight segments through pixel points: the line shows exactly the snapshots, never a smoothed high or low.
export function linePath(p: { x: number; y: number }[]): string {
  return p.map((q, i) => (i === 0 ? "M" : "L") + r1(q.x) + " " + r1(q.y)).join(" ");
}

// The area between a line (its path `d` through pixel points `p`) and the zero line at y0, or null
// when there is nothing to fill: fewer than two points, or a line narrower than MIN_FILL_PX (a sliver).
export function areaPath(p: { x: number; y: number }[], d: string, y0: number): string | null {
  if (p.length < 2) return null;
  const a = p[0].x;
  const b = p[p.length - 1].x;
  if (!(b - a >= MIN_FILL_PX)) return null;
  return d + " L" + b.toFixed(1) + " " + y0.toFixed(1) + " L" + a.toFixed(1) + " " + y0.toFixed(1) + " Z";
}

// ---- the current value --------------------------------------------------------------------------

// The series with the page's current net as its newest point, so the line ends on the header number.
// null (a score is delayed or missing): nothing is added - the line holds its last value. Live: at `now`.
// Not live: only when the value moved, one tick after the last point (never a flat tail out to `now`).
export function withCurrent(points: LivePoint[], now: number, current: number | null, live: boolean): LivePoint[] {
  const last = points[points.length - 1];
  if (!last || current === null) return points;
  const v = round2(current);
  if (!live && Math.round(last.v * 100) === Math.round(v * 100)) return points;
  const t = live ? now : Math.min(now, last.t + SNAPSHOT_STEP_MS);
  const point: LivePoint = { t: Math.max(t, last.t), v, on: true };
  return t <= last.t ? [...points.slice(0, -1), point] : [...points, point];
}

// ---- laying segments out on a compressed axis ---------------------------------------------------

type Laid = { pts: XPoint[]; from: number; to: number; a: number; b: number };

const timeLabel = (t: number, tz: string) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).replace(/\s/g, "");

// Segments end to end, each as wide as its own live time (at least `minMs`), one CUT_MS between them. The first
// starts at its own time, so a day with no cut keeps x = time. `cuts`: where each idle stretch was removed.
function layOut(segments: LivePoint[][], lift: (i: number) => number, minMs: number[]): { laid: Laid[]; cuts: { x: number; ms: number }[] } {
  const laid: Laid[] = [];
  let offset = segments[0][0].t;
  segments.forEach((s, i) => {
    const a = s[0].t;
    const width = Math.max(s[s.length - 1].t - a, minMs[i]);
    laid.push({
      pts: s.map((p) => ({ x: offset + (p.t - a), t: p.t, v: round2(lift(i) + p.v) })),
      from: offset,
      to: offset + width,
      a,
      b: s[s.length - 1].t,
    });
    offset += width + CUT_MS;
  });
  const cuts = laid.slice(1).map((s, i) => ({ x: s.from - CUT_MS / 2, ms: s.a - laid[i].b }));
  return { laid, cuts };
}

// ---- Today --------------------------------------------------------------------------------------

export type TodayInput = {
  points: LivePoint[];
  now: number;
  // The page's current net, or null while a score is delayed or missing.
  current: number | null;
  busy?: Busy;
  live: boolean;
  tz: string;
};

// One slate's line from its first live moment, idle stretches cut out, as one unbroken line; null with no point.
export function buildTodayModel(input: TodayInput): ChartModel | null {
  const series = withCurrent(input.points, input.now, input.current, input.live);
  const segments = liveSegments(series, input.busy);
  if (segments.length === 0) return null;
  const { laid, cuts } = layOut(segments, () => 0, segments.map(() => 0));
  const xMin = laid[0].from;
  const end = laid[laid.length - 1].pts.slice(-1)[0].x;
  const xMax = Math.max(end, xMin + MIN_TODAY_SPAN_MS);
  // Time labels per segment (its own clock), thinned so neighbours never collide.
  const apart = (xMax - xMin) / 9;
  const xTicks: { x: number; label: string }[] = [];
  const addTick = (x: number, label: string) => {
    if (xTicks.length === 0 || x - xTicks[xTicks.length - 1].x >= apart) xTicks.push({ x, label });
  };
  laid.forEach((s, i) => {
    // The last (or only) segment's axis runs on to the end of the plot.
    const upTo = i === laid.length - 1 ? s.a + (xMax - s.from) : s.b;
    const hours = xTicksFor(s.a, upTo, input.tz).map((k) => ({ x: s.from + (k.t - s.a), label: k.label }));
    if (laid.length > 1 && hours.length === 0) addTick(s.from, timeLabel(s.a, input.tz));
    for (const k of hours) addTick(k.x, k.label);
  });
  const y = niceY(laid.flatMap((s) => s.pts.map((p) => p.v)));
  return {
    xMin,
    xMax,
    yMin: y.min,
    yMax: y.max,
    yTicks: y.ticks,
    xTicks,
    dividers: [],
    dayLabels: [],
    breaks: cuts,
    lines: [{ key: "today", pts: laid.flatMap((s) => s.pts), tone: input.live ? "main" : "grey", dot: true }],
  };
}

// ---- 3 days -------------------------------------------------------------------------------------

export type Slate = { day: string; points: LivePoint[]; settled: number };

// A slate's settled result: its final row (source 4, `finalAt`), else its last row; in units.
export function slateSettled(rows: SnapshotRow[], finalAt: number | null): number {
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
    out.push({ day: s.day, points: s.rows.map(([t, c, on]) => ({ t, v: c / 100, ...(on === undefined ? {} : { on: on > 0 }) })), settled: slateSettled(s.rows, s.finalAt) });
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

export type RangeInput = { slates: Slate[]; todayKey: string; now: number; current: number | null; busy?: Busy; live: boolean; tz: string };

function slateSegments(input: RangeInput, s: Slate): LivePoint[][] {
  const isToday = s.day === input.todayKey;
  return liveSegments(isToday ? withCurrent(s.points, input.now, input.current, input.live) : s.points, isToday ? input.busy : []);
}

// Continuous: the slates end to end as one line on a compressed time axis (their live stretches only, idle time
// and the nights between them cut out), each slate's values lifted by the settled results of the slates before it.
// `total` is the running total at the end: the earlier slates' settled results plus today's (or the last slate's) net.
export function buildContinuousModel(input: RangeInput): (ChartModel & { total: number }) | null {
  const { slates } = input;
  if (slates.length === 0) return null;
  const parts: { slate: number; points: LivePoint[] }[] = [];
  const base: number[] = [];
  let total = 0;
  slates.forEach((s, i) => {
    base.push(total);
    for (const points of slateSegments(input, s)) parts.push({ slate: i, points });
    const end = s.day === input.todayKey && input.live && input.current !== null ? input.current : s.settled;
    total = round2(total + end);
  });
  // A slate drawn as a single point still gets room for its date label.
  const alone = (i: number) => parts[i].points.length === 1 && parts.filter((p) => p.slate === parts[i].slate).length === 1;
  const { laid, cuts } = layOut(
    parts.map((p) => p.points),
    (i) => base[parts[i].slate],
    parts.map((_, i) => (alone(i) ? MIN_WINDOW_MS : 0))
  );
  const dividers = cuts.filter((_, i) => parts[i + 1].slate !== parts[i].slate).map((c) => c.x);
  const dayLabels: { x: number; label: string }[] = [];
  slates.forEach((s, i) => {
    const mine = laid.filter((_, k) => parts[k].slate === i);
    if (mine.length > 0) dayLabels.push({ x: (mine[0].from + mine[mine.length - 1].to) / 2, label: slateDateLabel(s.day) });
  });
  const lines: ChartLine[] = [{ key: "continuous", pts: laid.flatMap((s) => s.pts), tone: input.live ? "main" : "grey", dot: true }];
  const y = niceY(lines[0].pts.map((p) => p.v));
  return {
    xMin: laid[0].from,
    xMax: laid[laid.length - 1].to,
    yMin: y.min,
    yMax: y.max,
    yTicks: y.ticks,
    xTicks: [],
    dividers,
    dayLabels,
    breaks: cuts,
    lines,
    total,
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

// "6:02PM" for a minute of the slate.
function minuteText(m: number): string {
  const total = Math.round(m) + DAY_START_HOUR * 60;
  const h = Math.floor(total / 60) % 24;
  const min = total % 60;
  return (h % 12 || 12) + ":" + String(min).padStart(2, "0") + (h >= 12 ? "PM" : "AM");
}

const CUT_MIN = CUT_MS / 60000;
const IDLE_GAP_MIN = IDLE_GAP_MS / 60000;

// Overlay: every slate on one time-of-day axis, as one line each. The axis keeps the minutes when any slate was
// live (gaps shorter than IDLE_GAP_MS included) and cuts out the rest, so the days still line up by clock time.
// Today in green / red (grey when inactive), earlier slates as thin grey lines labelled at their ends.
export function buildOverlayModel(input: RangeInput): ChartModel | null {
  const { slates } = input;
  if (slates.length === 0) return null;
  // Each slate's points from its first live moment to its last, and its live stretches' minute ranges.
  const per = slates.map((s) => {
    const isToday = s.day === input.todayKey;
    const series = isToday ? withCurrent(s.points, input.now, input.current, input.live) : s.points;
    const segments = liveSegments(series, isToday ? input.busy : []);
    const first = series.indexOf(segments[0][0]);
    const lastSeg = segments[segments.length - 1];
    const last = series.indexOf(lastSeg[lastSeg.length - 1]);
    return {
      slate: s,
      pts: series.slice(first, last + 1),
      ranges: segments.map((seg): [number, number] => [minuteOfSlate(seg[0].t, input.tz), minuteOfSlate(seg[seg.length - 1].t, input.tz)]),
    };
  });
  // The kept minutes: every slate's live ranges, merged across gaps shorter than IDLE_GAP_MS.
  const kept: [number, number][] = [];
  for (const [a, b] of per.flatMap((p) => p.ranges).sort((x, y) => x[0] - y[0])) {
    const last = kept[kept.length - 1];
    if (last && a - last[1] <= IDLE_GAP_MIN) last[1] = Math.max(last[1], b);
    else kept.push([a, b]);
  }
  const offsets: number[] = [];
  let offset = kept[0][0];
  for (const [a, b] of kept) {
    offsets.push(offset);
    offset += b - a + CUT_MIN;
  }
  const xOf = (m: number): number | null => {
    const k = kept.findIndex(([a, b]) => m >= a - 1e-9 && m <= b + 1e-9);
    return k < 0 ? null : offsets[k] + (m - kept[k][0]);
  };
  const lines: ChartLine[] = per.map(({ slate: s, pts }, i) => {
    const main = s.day === input.todayKey || i === slates.length - 1;
    const xs: XPoint[] = pts.flatMap((p) => {
      const x = xOf(minuteOfSlate(p.t, input.tz));
      return x === null ? [] : [{ x, t: p.t, v: round2(p.v) }];
    });
    if (main) return { key: s.day, pts: xs, tone: input.live ? "main" : "grey", dot: true };
    return { key: s.day, pts: xs, tone: "ghost", endLabel: slateWeekday(s.day) + " " + signed1(s.settled) };
  });
  const xMin = kept[0][0];
  const end = offsets[offsets.length - 1] + (kept[kept.length - 1][1] - kept[kept.length - 1][0]);
  const xMax = Math.max(end, xMin + 120);
  const span = (xMax - xMin) / 60;
  const step = span <= 8 ? 2 : span <= 16 ? 4 : 6;
  const apart = (xMax - xMin) / 9;
  const xTicks: { x: number; label: string }[] = [];
  const addTick = (x: number, label: string) => {
    if (xTicks.length === 0 || x - xTicks[xTicks.length - 1].x >= apart) xTicks.push({ x, label });
  };
  kept.forEach(([a, b], k) => {
    // The last range's axis runs on to the end of the plot.
    const upTo = k === kept.length - 1 ? a + (xMax - offsets[k]) : b;
    let any = false;
    for (let m = Math.ceil(a / 60) * 60; m <= upTo; m += 60) {
      const h = (m / 60 + DAY_START_HOUR) % 24;
      if (h % step === 0) {
        addTick(offsets[k] + (m - a), hourText(h));
        any = true;
      }
    }
    if (kept.length > 1 && !any) addTick(offsets[k], minuteText(a));
  });
  const breaks = kept.slice(1).map(([a], k) => ({ x: offsets[k + 1] - CUT_MIN / 2, ms: (a - kept[k][1]) * 60000 }));
  const y = niceY(lines.flatMap((l) => l.pts.map((p) => p.v)));
  return { xMin, xMax, yMin: y.min, yMax: y.max, yTicks: y.ticks, xTicks, dividers: [], dayLabels: [], breaks, lines };
}

// ---- status panel -------------------------------------------------------------------------------

export type PulseCounts = { winning: number; losing: number; tied: number; pending: number; awaitingGrade: number; settled: number };

// The tiles' counts: a final that isn't graded yet counts as winning / losing / tied by the same provisional
// result the line uses (it also stays in "Awaiting grade").
export function tileCounts(counts: PulseCounts, awaiting: { won: number; lost: number; push: number }): PulseCounts {
  return { ...counts, winning: counts.winning + awaiting.won, losing: counts.losing + awaiting.lost, tied: counts.tied + awaiting.push };
}

export type PulseStatus = {
  // LIVE PICKS: winning + losing + pending (tied has its own line).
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

export type RunStats = { best: number; worst: number; current: number };

// The strip under the chart, from the line the chart shows (the one ending in the dot, else the last):
// best run = the biggest rise from a low to a later high, worst drawdown = the biggest fall from a high to a later
// low (0 or negative), current = where the line ends. null with no line.
export function runStats(model: ChartModel | null): RunStats | null {
  if (!model) return null;
  const line = [...model.lines].reverse().find((l) => l.dot) ?? model.lines[model.lines.length - 1];
  if (!line || line.pts.length === 0) return null;
  let low = Infinity;
  let high = -Infinity;
  let best = 0;
  let worst = 0;
  for (const p of line.pts) {
    low = Math.min(low, p.v);
    high = Math.max(high, p.v);
    best = Math.max(best, p.v - low);
    worst = Math.min(worst, p.v - high);
  }
  return { best: round2(best), worst: round2(worst), current: round2(line.pts[line.pts.length - 1].v) };
}

// The chart's hover / touch readout: the point of the line the chart follows (the one ending in the dot, else the
// last) nearest to plot x `x`. null with no line.
export function nearestPoint(model: ChartModel, x: number): XPoint | null {
  const line = [...model.lines].reverse().find((l) => l.dot) ?? model.lines[model.lines.length - 1];
  if (!line || line.pts.length === 0) return null;
  let best = line.pts[0];
  for (const p of line.pts) if (Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
  return best;
}

// "8:42 PM" (with the weekday, "Sat 8:42 PM", on the 3-day views) in the viewer's time zone.
export function readoutTime(t: number, tz: string, withDay: boolean): string {
  return new Date(t).toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", ...(withDay ? { weekday: "short" } : {}) });
}

// The chip under the Market Pulse card's net number. Today and Overlay (whose number is today's net): today's ROI,
// net units for every unit risked (LivePortfolio.roiPct, already worked out on the page). 3D Continuous (whose number
// is the running total): today's net against the slate before it, in units, from the slates the 3D view already
// loaded. A percent change in units isn't used: it breaks when the earlier day is negative or near zero.
export type NetChip = { text: string; dir: "up" | "down" | "flat" };
export function netChip(input: {
  view: "today" | "3d";
  mode: "continuous" | "overlay";
  roiPct: number | null;
  slates: Slate[] | null;
  todayKey: string;
}): NetChip | null {
  const dirOf = (v: number): NetChip["dir"] => (v > 0.005 ? "up" : v < -0.005 ? "down" : "flat");
  if (input.view === "3d" && input.mode === "continuous") {
    const s = input.slates;
    if (!s || s.length < 2 || s[s.length - 1].day !== input.todayKey) return null;
    const prev = s[s.length - 2];
    const diff = Math.round((s[s.length - 1].settled - prev.settled) * 100) / 100;
    const when = prev.day === addDaysToDateKey(input.todayKey, -1) ? "yesterday" : slateWeekday(prev.day);
    return { text: Math.abs(diff).toFixed(2) + "u vs " + when, dir: dirOf(diff) };
  }
  if (input.roiPct === null) return null;
  return { text: Math.abs(input.roiPct).toFixed(1) + "% ROI", dir: dirOf(input.roiPct) };
}
