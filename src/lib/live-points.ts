// The Live line's points. Pure and client-safe.
//
// One source of truth: the line is the server's live_snapshots rows for today's slate (written only by the
// live-snapshots cron, every 5 minutes) plus, for the time since the last read, this tab's own points taken
// AT THE CRON'S TICKS with the cron's valuation - so an open tab and a reloaded one draw the same points.
// Nothing is kept on the device, and the browser never writes a row.

export type LivePoint = {
  t: number;
  v: number;
  // false: nothing was winning, losing or tied at this instant (lib/live-pulse-chart.ts collapses idle time).
  on?: boolean;
  // Server rows only: how many of the slate's picks were graded.
  g?: number;
};

// In-memory points per tab; a whole day of 5-minute ticks stays far under this.
export const MAX_LIVE_POINTS = 2000;

// Snapshot sources, as stored in live_snapshots.source: the cron's live row and its one final row
// per finished slate. 2 and 3 were an open tab's own writes (timed / on a final), retired 2026-12-07;
// rows written before then keep them.
export const SNAPSHOT_SOURCE = { live: 1, final: 4 } as const;

// The cron's schedule (vercel.json): every 5 minutes at :02, :07, ... (a test pins the two together).
export const SNAPSHOT_STEP_MS = 5 * 60 * 1000;
export const SNAPSHOT_OFFSET_MS = 2 * 60 * 1000;

// The cron tick at or before `now`.
export function tickSlot(now: number): number {
  return Math.floor((now - SNAPSHOT_OFFSET_MS) / SNAPSHOT_STEP_MS) * SNAPSHOT_STEP_MS + SNAPSHOT_OFFSET_MS;
}

// This tab's point for the current tick, under the cron's own write rule: one per tick that began while the
// tab was watching (`since`), written while a pick can still move, else only when the net changed from the
// line's last value (`lastV`). Returns the same array when nothing is written.
export function recordTick(
  points: LivePoint[],
  now: number,
  v: number,
  opts: { movable: boolean; on: boolean; since: number; lastV: number | null }
): LivePoint[] {
  const slot = tickSlot(now);
  const last = points[points.length - 1];
  if (slot < opts.since || (last && last.t >= slot)) return points;
  const cents = Math.round(v * 100);
  if (!opts.movable && opts.lastV !== null && Math.round(opts.lastV * 100) === cents) return points;
  const next = [...points, { t: slot, v: cents / 100, on: opts.on }];
  return next.length > MAX_LIVE_POINTS ? next.slice(next.length - MAX_LIVE_POINTS) : next;
}

// A server row: [ts ms, netCents, anything winning / losing / tied (1 | 0), graded picks].
export type SnapshotRow = [number, number, number?, number?];

export function pointsFromSnapshotRows(rows: SnapshotRow[]): LivePoint[] {
  return rows.map(([t, cents, on, g]) => ({
    t,
    v: cents / 100,
    ...(on === undefined ? {} : { on: on > 0 }),
    ...(g === undefined ? {} : { g }),
  }));
}

// Two point sets as one line: sorted by time, one point per timestamp (`b` wins
// a tie), capped like the in-memory series. Used for server rows + a refetch's
// newer rows, and for server rows + this tab's own points.
export function mergeLivePoints(a: LivePoint[], b: LivePoint[]): LivePoint[] {
  const byT = new Map<number, LivePoint>();
  for (const p of a) byT.set(p.t, p);
  for (const p of b) byT.set(p.t, p);
  const out = Array.from(byT.values()).sort((a, b) => a.t - b.t);
  return out.length > MAX_LIVE_POINTS ? out.slice(out.length - MAX_LIVE_POINTS) : out;
}

// A tick's server row replaces this tab's point for that tick (the row is stamped when the cron wrote it,
// some seconds into the tick).
export const LOCAL_NEAR_SERVER_MS = SNAPSHOT_STEP_MS / 2;

// The Live line: the server's rows plus this tab's own points for ticks no server row covers.
export function mergeServerAndLocal(server: LivePoint[], local: LivePoint[], nearMs = LOCAL_NEAR_SERVER_MS): LivePoint[] {
  if (server.length === 0) return mergeLivePoints(server, local);
  const st = server.map((p) => p.t).sort((a, b) => a - b);
  // Distance to the nearest server row (binary search over the sorted times).
  const nearest = (t: number) => {
    let lo = 0;
    let hi = st.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (st[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    const d1 = Math.abs(st[lo] - t);
    const d0 = lo > 0 ? Math.abs(st[lo - 1] - t) : Infinity;
    return Math.min(d0, d1);
  };
  return mergeLivePoints(server, local.filter((p) => nearest(p.t) > nearMs));
}

// The newest server timestamp held, for the next refetch's `since`, or null.
export function newestT(points: LivePoint[]): number | null {
  return points.length === 0 ? null : points[points.length - 1].t;
}
