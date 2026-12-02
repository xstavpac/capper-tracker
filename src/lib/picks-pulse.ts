// Picks Pulse: the Live tab banner's line. It draws the Momentum card's Live series
// (lib/live-points.ts points, merged server rows + this tab's own) with the same rules as
// buildLiveMomentum: straight segments, and a dotted tail from the last point to the current
// value only when the last point is more than LIVE_TAIL_AFTER_MS old. No axes or labels; the
// only text is the count row. Pure and client-safe.
import { LIVE_TAIL_AFTER_MS } from "@/lib/momentum";
import type { LivePoint } from "@/lib/live-points";
import { windowLivePoints } from "@/lib/live-chart-window";

// The art area in banner units (1 unit = .1cqw of the banner card, the unit components/banners/live.tsx draws in).
export const PULSE_W = 264;
export const PULSE_H = 74;
const PAD_X = 5;
const PAD_Y = 7;
// The phone line's own box (the banner's bottom strip below 900px, live-pulse.tsx PicksPulseNarrow): wide and thin,
// drawn stretched, with the end dot laid over it by percentage.
export const PULSE_NARROW = { w: 300, h: 100, padX: 1, padY: 14 } as const;
// The desktop card's sparkline (live-pulse.tsx PicksPulseWide): drawn stretched to the card's plot box, which runs the
// card's full width (so the dashed zero line does too); the line keeps padX units in from each edge. The end dot is laid
// over it by percentage so it stays round.
export const PULSE_CARD = { w: 400, h: 64, padX: 16, padY: 8 } as const;
export type PulseGeom = { w: number; h: number; padX: number; padY: number };
// Shortest x span, so a first point does not stretch across the whole width.
const MIN_SPAN_MS = 30 * 60 * 1000;

export type PulseInput = {
  // At least one of today's picks has started or settled (LivePortfolioCtx.visible).
  visible: boolean;
  points: LivePoint[];
  now: number;
  // The live net right now (portfolio.netUnits).
  current: number;
  // The chart's start window (liveWindowCutoff, LivePortfolioCtx.chartFrom): the line starts at the
  // first point at or after it, keeping that point's real value. No label here. Null = the whole day.
  from?: number | null;
};

export type PulseShape = {
  // "M x y L x y ..." through the points, straight segments.
  line: string;
  // The dotted tail's own path (last point -> now at the current value), or null.
  tail: string | null;
  end: { x: number; y: number };
  // The zero baseline's y, or null when 0 is outside the plotted range.
  zeroY: number | null;
  // Always the y of 0 (the plotted range always contains it; at the box's edge when every value is on one side).
  baseY: number;
  // The line (and tail) closed down to baseY: the tinted area between the line and zero.
  area: string;
  tone: "green" | "red";
};

const r1 = (n: number) => Math.round(n * 10) / 10;

// null = no line yet: nothing started today, or no point yet (the card then draws only its dashed zero line).
export function buildPulse(input: PulseInput, geom: PulseGeom = { w: PULSE_W, h: PULSE_H, padX: PAD_X, padY: PAD_Y }): PulseShape | null {
  const { now, current } = input;
  const { points } = windowLivePoints(input.points, input.from);
  const { w: W, h: H, padX, padY } = geom;
  if (!input.visible || points.length === 0) return null;
  const last = points[points.length - 1];
  const tail = now - last.t > LIVE_TAIL_AFTER_MS ? { t: now, v: Math.round(current * 100) / 100 } : null;
  const all = tail ? [...points, tail] : points;
  const xStart = points[0].t;
  const xEnd = Math.max(last.t, now, xStart + MIN_SPAN_MS);
  let lo = Math.min(...all.map((p) => p.v), 0);
  let hi = Math.max(...all.map((p) => p.v), 0);
  if (hi - lo < 1) {
    lo -= 0.5;
    hi += 0.5;
  }
  const x = (t: number) => r1(padX + ((t - xStart) / (xEnd - xStart)) * (W - 2 * padX));
  const y = (v: number) => r1(H - padY - ((v - lo) / (hi - lo)) * (H - 2 * padY));
  const line = points.map((p, i) => (i === 0 ? "M" : "L") + x(p.t) + " " + y(p.v)).join(" ");
  const endPoint = tail ?? last;
  const baseY = y(0);
  const area = all.map((p, i) => (i === 0 ? "M" : "L") + x(p.t) + " " + y(p.v)).join(" ") + " L" + x(endPoint.t) + " " + baseY + " L" + x(points[0].t) + " " + baseY + " Z";
  return {
    line,
    tail: tail ? "M" + x(last.t) + " " + y(last.v) + " L" + x(tail.t) + " " + y(tail.v) : null,
    end: { x: x(endPoint.t), y: y(endPoint.v) },
    zeroY: lo < 0 && hi > 0 ? baseY : null,
    baseY,
    area,
    tone: current >= 0 ? "green" : "red",
  };
}

export type PulseCountsIn = { winning: number; losing: number; tied: number; pending: number; awaitingGrade: number; settled: number };

// The count row's pills: winning, losing, pending (zeros left out).
export function pulseCountPills(c: PulseCountsIn): { key: "winning" | "losing" | "pending"; n: number; label: string }[] {
  return (
    [
      { key: "winning", n: c.winning, label: c.winning + " winning" },
      { key: "losing", n: c.losing, label: c.losing + " losing" },
      { key: "pending", n: c.pending, label: c.pending + " pending" },
    ] as const
  ).filter((p) => p.n > 0).map((p) => ({ ...p }));
}

// The desktop card's state (live-pulse.tsx PicksPulseWide). The card is always rendered; only its contents change.
//   loading  - no data yet (no LivePortfolioProvider: the /live loading skeleton, before the page arrives)
//   empty    - no picks today
//   live     - at least one pick's game is in progress (LivePortfolio.inPlay)
//   finished - none in progress, at least one already played (started or graded: LivePortfolioCtx.visible)
//   before   - picks today, none started yet
export type PulseCardState = "loading" | "live" | "finished" | "before" | "empty";
export type PulseCardStateIn = { total: number; inPlay: number; visible: boolean };

export function pulseCardState(s: PulseCardStateIn | null): PulseCardState {
  if (!s) return "loading";
  if (s.total === 0) return "empty";
  if (s.inPlay > 0) return "live";
  return s.visible ? "finished" : "before";
}

// The finished state's pills: won, lost, pending (zeros left out, like pulseCountPills).
export function pulseRecordPills(r: { won: number; lost: number }, pending: number): { key: "winning" | "losing" | "pending"; n: number; label: string }[] {
  return (
    [
      { key: "winning", n: r.won, label: r.won + " won" },
      { key: "losing", n: r.lost, label: r.lost + " lost" },
      { key: "pending", n: pending, label: pending + " pending" },
    ] as const
  ).filter((p) => p.n > 0).map((p) => ({ ...p }));
}

// The before-first-game pill.
export function pulseWaitingLabel(total: number): string {
  return total + (total === 1 ? " pick waiting" : " picks waiting");
}
