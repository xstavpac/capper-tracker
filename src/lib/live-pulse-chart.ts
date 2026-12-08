// Market Pulse on the Live tab (components/live/live-pulse-chart.tsx): the chart's geometry and the status
// panel's numbers. Pure and client-safe: no DOM, no network.
//
// Three views, all built into one ChartModel (x in "plot units", y in net units) the card draws:
//   Today      - today's live line (lib/live-points.ts points), from the first live moment.
//   Continuous - the last 3 slates side by side, each starting from the previous slate's settled result
//                (its final row, source 4, else its last row), so the line is one running total.
//   Overlay    - the same slates aligned by time of day; earlier slates as thin grey lines.
//
// Idle time is collapsed (display only): a stretch longer than IDLE_GAP_MS with no pick live leaves the axis
// and the line, marked "⋯ 6h idle"; the line is never drawn across it. A point is live when something was
// winning, losing or tied, when its value moved, or while one of today's picks' games was due to be on.
// Points are never invented: the only point added is the page's current net (the header's own number).
import { SNAPSHOT_STEP_MS, type LivePoint, type SnapshotRow } from "@/lib/live-points";
import { localParts, xTicksFor } from "@/lib/momentum";

export type SlateRows = { day: string; finalAt: number | null; rows: SnapshotRow[] };

// A line narrower than this (CSS px) gets no area fill: a fill that thin draws as a stray vertical bar.
export const MIN_FILL_PX = 6;
// The 3D view: today and the 2 slates before it (the API's MAX_RANGE_SLATES).
export const RANGE_SLATES = 3;
// A quiet stretch longer than this is collapsed.
export const IDLE_GAP_MS = 20 * 60 * 1000;
// Shortest width a live segment is drawn with, so a single point still has room.
const MIN_SEGMENT_MS = SNAPSHOT_STEP_MS;
// A break marker's width, as a share of the live time drawn.
const BREAK_SHARE = 0.09;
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

// The line's live segments, oldest first. With nothing live at all, the last point alone.
export function liveSegments(points: LivePoint[], busy: Busy = []): LivePoint[][] {
  if (points.length === 0) return [];
  const inBusy = (t: number) => busy.some(([a, b]) => t >= a && t <= b);
  const active = points.filter((p, i) => p.on !== false || (i > 0 && Math.round(p.v * 100) !== Math.round(points[i - 1].v * 100)) || inBusy(p.t));
  if (active.length === 0) return [[points[points.length - 1]]];
  const out: LivePoint[][] = [[active[0]]];
  for (let i = 1; i < active.length; i++) {
    const a = active[i - 1].t;
    const b = active[i].t;
    // A hole in the data while a game was on is not idle time.
    if (b - a > IDLE_GAP_MS && !busy.some(([x, y]) => x <= a && y >= b)) out.push([]);
    out[out.length - 1].push(active[i]);
  }
  return out;
}

// "⋯ 45m idle" / "⋯ 6h idle"
export function idleLabel(ms: number): string {
  const min = Math.round(ms / 60000);
  return "⋯ " + (min < 60 ? min + "m" : Math.round(min / 60) + "h") + " idle";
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
  // Continuous: a dashed vertical line between two slates, and each slate's date label over its window.
  dividers: number[];
  dayLabels: { x: number; label: string }[];
  // Collapsed idle time: where the axis skips, and how long it skipped.
  breaks: { x: number; label: string }[];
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

// Segments side by side, each as wide as its own live time, a break's width between them. The first starts at
// its own time, so a day with no break keeps x = time.
function layOut(segments: LivePoint[][], lift: (i: number) => number, minMs: number[]): { laid: Laid[]; gap: number } {
  const widths = segments.map((s, i) => Math.max(s[s.length - 1].t - s[0].t, minMs[i]));
  const gap = widths.reduce((a, b) => a + b, 0) * BREAK_SHARE;
  const laid: Laid[] = [];
  let offset = segments[0][0].t;
  segments.forEach((s, i) => {
    const a = s[0].t;
    laid.push({
      pts: s.map((p) => ({ x: offset + (p.t - a), t: p.t, v: round2(lift(i) + p.v) })),
      from: offset,
      to: offset + widths[i],
      a,
      b: s[s.length - 1].t,
    });
    offset += widths[i] + gap;
  });
  return { laid, gap };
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

// One slate's line from its first live moment, idle stretches collapsed, or null with no point.
export function buildTodayModel(input: TodayInput): ChartModel | null {
  const series = withCurrent(input.points, input.now, input.current, input.live);
  const segments = liveSegments(series, input.busy);
  if (segments.length === 0) return null;
  const { laid, gap } = layOut(segments, () => 0, segments.map(() => MIN_SEGMENT_MS));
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
    breaks: laid.slice(1).map((s, i) => ({ x: s.from - gap / 2, label: idleLabel(s.a - laid[i].b) })),
    lines: laid.map((s, i) => ({ key: "today:" + i, pts: s.pts, tone: input.live ? "main" : "grey", dot: i === laid.length - 1 })),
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

// Continuous: slates side by side on a compressed time axis (their live segments only, with a break between),
// each slate's values lifted by the settled results of the slates before it. `total` is the running total at the
// end: the earlier slates' settled results plus today's (or the last slate's) net.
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
  const alone = (i: number) => parts.filter((p) => p.slate === parts[i].slate).length === 1;
  const { laid, gap } = layOut(
    parts.map((p) => p.points),
    (i) => base[parts[i].slate],
    parts.map((_, i) => (alone(i) ? MIN_WINDOW_MS : MIN_SEGMENT_MS))
  );
  const dividers: number[] = [];
  const breaks: { x: number; label: string }[] = [];
  const dayLabels: { x: number; label: string }[] = [];
  laid.forEach((s, i) => {
    if (i === 0) return;
    const x = s.from - gap / 2;
    breaks.push({ x, label: idleLabel(s.a - laid[i - 1].b) });
    if (parts[i].slate !== parts[i - 1].slate) dividers.push(x);
  });
  slates.forEach((s, i) => {
    const mine = laid.filter((_, k) => parts[k].slate === i);
    if (mine.length > 0) dayLabels.push({ x: (mine[0].from + mine[mine.length - 1].to) / 2, label: slateDateLabel(s.day) });
  });
  const lines: ChartLine[] = laid.map((s, i) => ({
    key: slates[parts[i].slate].day + ":" + i,
    pts: s.pts,
    tone: input.live ? "main" : "grey",
    dot: i === laid.length - 1,
  }));
  const y = niceY(lines.flatMap((l) => l.pts.map((p) => p.v)));
  return {
    xMin: laid[0].from,
    xMax: laid[laid.length - 1].to,
    yMin: y.min,
    yMax: y.max,
    yTicks: y.ticks,
    xTicks: [],
    dividers,
    dayLabels,
    breaks,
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

// Overlay: every slate on one time-of-day axis (from its first to its last active minute across the slates).
// Today in green / red (grey when inactive), earlier slates as thin grey lines labelled at their ends. The axis
// stays the clock (the slates are compared by time), so idle stretches only break the lines.
export function buildOverlayModel(input: RangeInput): ChartModel | null {
  const { slates } = input;
  if (slates.length === 0) return null;
  const lines: ChartLine[] = slates.flatMap((s, i) => {
    const main = s.day === input.todayKey || i === slates.length - 1;
    const segments = slateSegments(input, s);
    return segments.map((seg, k): ChartLine => {
      const pts: XPoint[] = seg.map((p) => ({ x: minuteOfSlate(p.t, input.tz), t: p.t, v: round2(p.v) }));
      const key = s.day + ":" + k;
      const last = k === segments.length - 1;
      if (main) return { key, pts, tone: input.live ? "main" : "grey", dot: last };
      return { key, pts, tone: "ghost", ...(last ? { endLabel: slateWeekday(s.day) + " " + signed1(s.settled) } : {}) };
    });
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
  return { xMin, xMax, yMin: y.min, yMax: y.max, yTicks: y.ticks, xTicks, dividers: [], dayLabels: [], breaks: [], lines };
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
