// Where the Live line starts: the Momentum card's Live view (buildLiveMomentum) and Picks Pulse
// (buildPulse) skip the quiet early part of the day, when one or two early games would otherwise
// stretch the x axis into a long flat line and crowd the evening slate into the right edge.
//
// The window opens at the first point at or after the moment a quarter of the day's picks have
// started (each pick's game time). The points before it are folded: the line's first point keeps
// its real cumulative value (no reset to 0), and the Live view labels the net at the cutoff
// ("Earlier: +0.80u"). When no point qualifies (a small slate, or the cutoff not reached yet) the
// whole day is shown. Pure and client-safe; it reads only data the page already holds.
import type { LivePoint } from "@/lib/live-points";

// The share of the day's picks that must have started before the line begins.
export const LIVE_WINDOW_SHARE = 0.25;

// The game time by which LIVE_WINDOW_SHARE of the picks have started (epoch ms), or null with no picks.
export function liveWindowCutoff(startTimesMs: number[], share = LIVE_WINDOW_SHARE): number | null {
  const times = startTimesMs.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (times.length === 0) return null;
  const k = Math.max(1, Math.ceil(times.length * share));
  return times[k - 1];
}

export type WindowedPoints = {
  points: LivePoint[];
  // The net at the cutoff (the last folded point's value), or null when nothing was folded.
  earlier: number | null;
};

// The points from the first one at or after `from`; the whole series when `from` is null, when no
// point qualifies, or when the first point already does.
export function windowLivePoints(points: LivePoint[], from: number | null | undefined): WindowedPoints {
  if (from === null || from === undefined) return { points, earlier: null };
  const i = points.findIndex((p) => p.t >= from);
  if (i <= 0) return { points, earlier: null };
  return { points: points.slice(i), earlier: Math.round(points[i - 1].v * 100) / 100 };
}
