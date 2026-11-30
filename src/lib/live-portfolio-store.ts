// The live portfolio chart's points for one day, kept in localStorage so a
// reload keeps the curve. Keyed by user, Eastern day and the page's filters
// (a filtered view has its own net, so its own curve). Every storage access is
// wrapped: a full, disabled or corrupt store just means no saved curve.
// Pure apart from the Storage handed in; client-safe.

export type LivePoint = { t: number; v: number };

export const LIVE_POINTS_PREFIX = "bv:live-portfolio:v1:";
export const MAX_LIVE_POINTS = 2000;

export function livePointsKey(userId: string, dayKey: string, filterKey: string): string {
  return LIVE_POINTS_PREFIX + userId + ":" + dayKey + ":" + filterKey;
}

function isPoint(x: unknown): x is LivePoint {
  return !!x && typeof (x as LivePoint).t === "number" && Number.isFinite((x as LivePoint).t) && typeof (x as LivePoint).v === "number" && Number.isFinite((x as LivePoint).v);
}

export function loadLivePoints(storage: Storage | null | undefined, key: string): LivePoint[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isPoint).slice(-MAX_LIVE_POINTS);
  } catch {
    return [];
  }
}

export function saveLivePoints(storage: Storage | null | undefined, key: string, points: LivePoint[]): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(points.slice(-MAX_LIVE_POINTS)));
  } catch {
    // Quota or a disabled store: the curve just isn't kept across reloads.
  }
}

// Drops every saved day but `dayKey` (any user, any filter).
export function pruneLivePoints(storage: Storage | null | undefined, dayKey: string): void {
  if (!storage) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(LIVE_POINTS_PREFIX)) continue;
      const day = k.slice(LIVE_POINTS_PREFIX.length).split(":")[1];
      if (day !== dayKey) stale.push(k);
    }
    for (const k of stale) storage.removeItem(k);
  } catch {
    // Nothing to do: pruning is best effort.
  }
}

// Appends a point when the net moved (to the cent) or the series is empty;
// returns the same array when nothing changed. Capped at MAX_LIVE_POINTS.
export function appendLivePoint(points: LivePoint[], t: number, v: number): LivePoint[] {
  const value = Math.round(v * 100) / 100;
  const last = points[points.length - 1];
  if (last && Math.round(last.v * 100) === Math.round(value * 100)) return points;
  const next = [...points, { t, v: value }];
  return next.length > MAX_LIVE_POINTS ? next.slice(next.length - MAX_LIVE_POINTS) : next;
}

// localStorage itself can throw on access (some privacy modes).
export function safeLocalStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
