// Admin-only stretch readout under the /picks Momentum card: how long down and up swings in Unique
// Picks units usually last, and how far into the current one the viewer is. Pure and client-safe; the
// rows come from server/data/momentum-stretches.ts (Unique net units per settle hour).
//
// A swing is a leg of the running-units line between two turning points. A down swing runs from a
// high to the lowest point before units climb back STRETCH_TURN_UNITS above that low; an up swing is
// the mirror (a low to the highest point before units fall STRETCH_TURN_UNITS below it). Smaller
// wiggles stay inside the leg they happen in. A swing's length is the time between its two turning
// points, measured on settle time. The leg still running at the end of the rows is the "current"
// one: it started at the last confirmed turning point and is not counted in the averages. The first
// leg isn't counted either, because it starts wherever the rows happen to start, not at a real turn.
//
// No minimum sample: the counts are shown next to the averages, and a direction with no finished
// swing yet says so.

export type HourlyNet = { t: number; net: number }; // t = epoch ms of the settle hour

export const STRETCH_TURN_UNITS = 10;

export type StretchDir = "down" | "up";
export type StretchSide = { count: number; avgMs: number | null };
export type StretchSummary = {
  down: StretchSide;
  up: StretchSide;
  // The swing still running: its direction, when it started, and units moved since then.
  current: { dir: StretchDir; startT: number; units: number } | null;
};

const H = 3600000;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function summarizeStretches(rows: HourlyNet[], turn: number = STRETCH_TURN_UNITS): StretchSummary {
  const sorted = [...rows].sort((a, b) => a.t - b.t);
  const legs: { dir: StretchDir; ms: number }[] = [];
  let legsSeen = 0;
  const finish = (d: StretchDir, ms: number) => {
    if (legsSeen++ > 0) legs.push({ dir: d, ms });
  };
  if (sorted.length === 0) return { down: { count: 0, avgMs: null }, up: { count: 0, avgMs: null }, current: null };

  // The line starts at 0u just before the first settle hour.
  let v = 0;
  let dir: StretchDir | null = null; // unknown until the first move of `turn` units either way
  let pivotV = 0;
  let pivotT = sorted[0].t;
  // The running leg's most extreme point. Before a direction exists it is the high so far, and
  // lowV / lowT hold the low so far, until the line is `turn` away from one of them.
  let extV = 0;
  let extT = sorted[0].t;
  let lowV = 0;
  let lowT = sorted[0].t;

  for (const r of sorted) {
    v = round2(v + r.net);
    if (dir === null) {
      if (v > extV) {
        extV = v;
        extT = r.t;
      }
      if (v < lowV) {
        lowV = v;
        lowT = r.t;
      }
      if (extV - v >= turn) {
        // Fell `turn` from the high: the line was rising to that high, and is now falling from it.
        dir = "down";
        pivotV = extV;
        pivotT = extT;
        extV = v;
        extT = r.t;
      } else if (v - lowV >= turn) {
        dir = "up";
        pivotV = lowV;
        pivotT = lowT;
        extV = v;
        extT = r.t;
      }
      continue;
    }
    if (dir === "down") {
      if (v < extV) {
        extV = v;
        extT = r.t;
      } else if (v - extV >= turn) {
        finish("down", extT - pivotT);
        dir = "up";
        pivotV = extV;
        pivotT = extT;
        extV = v;
        extT = r.t;
      }
    } else {
      if (v > extV) {
        extV = v;
        extT = r.t;
      } else if (extV - v >= turn) {
        finish("up", extT - pivotT);
        dir = "down";
        pivotV = extV;
        pivotT = extT;
        extV = v;
        extT = r.t;
      }
    }
  }

  const side = (d: StretchDir): StretchSide => {
    const ms = legs.filter((l) => l.dir === d).map((l) => l.ms);
    return { count: ms.length, avgMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null };
  };
  return {
    down: side("down"),
    up: side("up"),
    current: dir === null ? null : { dir, startT: pivotT, units: round2(v - pivotV) },
  };
}

// Short durations in hours, longer ones in days: "18 hours", "1 hour", "2.8 days", "3 days".
export function formatStretchDuration(ms: number): string {
  const hours = Math.max(0, ms) / H;
  if (hours < 24) {
    const h = Math.round(hours);
    return h === 1 ? "1 hour" : h + " hours";
  }
  const d = Math.round((hours / 24) * 10) / 10;
  return (Number.isInteger(d) ? String(d) : d.toFixed(1)) + (d === 1 ? " day" : " days");
}

const signedU = (u: number) => (u > 0.005 ? "+" : u < -0.005 ? "−" : "") + Math.abs(u).toFixed(1) + "u";

function sideText(label: string, s: StretchSide): string {
  if (s.avgMs === null) return label + " swings: none finished yet";
  return label + " swings last about " + formatStretchDuration(s.avgMs) + " (" + s.count + ")";
}

// The readout as one or two short sentences, e.g.
//   "Down swings last about 2.8 days (25). Up swings last about 2.4 days (26)."
//   "This down swing is 1 day in, −52.0u."
export function stretchReadout(s: StretchSummary, now: number): { averages: string; current: string | null } {
  const averages = sideText("Down", s.down) + ". " + sideText("Up", s.up) + ".";
  const current = s.current
    ? "This " + s.current.dir + " swing is " + formatStretchDuration(now - s.current.startT) + " in, " + signedU(s.current.units) + "."
    : null;
  return { averages, current };
}
