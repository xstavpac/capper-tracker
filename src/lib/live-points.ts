// The Momentum card's Live line: its points. Pure and client-safe.
//
// One source of truth: the line is the server's live_snapshots rows for today's
// slate (written only by the live-snapshots cron, every 5 minutes) plus the points
// this tab has drawn in memory since it loaded. Nothing is kept on the device, and
// the browser never writes a row.

export type LivePoint = { t: number; v: number };

// In-memory points per tab; a long evening at a point per net change stays well under this.
export const MAX_LIVE_POINTS = 2000;

// Snapshot sources, as stored in live_snapshots.source: the cron's live row and its one final row
// per finished slate. 2 and 3 were an open tab's own writes (timed / on a final), retired 2026-12-07;
// rows written before then keep them.
export const SNAPSHOT_SOURCE = { live: 1, final: 4 } as const;

// Appends a point when the net moved (to the cent) or the series is empty;
// returns the same array when nothing changed. Capped at MAX_LIVE_POINTS.
export function appendLivePoint(points: LivePoint[], t: number, v: number): LivePoint[] {
  const value = Math.round(v * 100) / 100;
  const last = points[points.length - 1];
  if (last && Math.round(last.v * 100) === Math.round(value * 100)) return points;
  const next = [...points, { t, v: value }];
  return next.length > MAX_LIVE_POINTS ? next.slice(next.length - MAX_LIVE_POINTS) : next;
}

// The server's rows ([ts ms, netCents]) as points.
export function pointsFromSnapshotRows(rows: [number, number][]): LivePoint[] {
  return rows.map(([t, cents]) => ({ t, v: cents / 100 }));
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

// Server rows (live_snapshots: the cron's, and every tab's) are stamped by the server's clock; this
// tab's own points by the device's. A local point this close to a server row is dropped, so two values
// from different instants (and clocks) never stack at nearly the same x.
export const LOCAL_NEAR_SERVER_MS = 3 * 60 * 1000;

// The Live line: the server's rows plus this tab's own points, minus every local point within
// LOCAL_NEAR_SERVER_MS of a server row. One exception: the newest local point is kept when it is the
// newest point overall - it carries the live net right now, so the line ends where the header number is.
export function mergeServerAndLocal(server: LivePoint[], local: LivePoint[], nearMs = LOCAL_NEAR_SERVER_MS): LivePoint[] {
  if (server.length === 0) return mergeLivePoints(server, local);
  const st = server.map((p) => p.t).sort((a, b) => a - b);
  const newestServer = st[st.length - 1];
  const newestLocal = local.length > 0 ? local.reduce((a, p) => (p.t > a.t ? p : a), local[0]) : null;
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
  const kept = local.filter((p) => (p === newestLocal && p.t > newestServer) || nearest(p.t) > nearMs);
  return mergeLivePoints(server, kept);
}

// The newest server timestamp held, for the next refetch's `since`, or null.
export function newestT(points: LivePoint[]): number | null {
  return points.length === 0 ? null : points[points.length - 1].t;
}
