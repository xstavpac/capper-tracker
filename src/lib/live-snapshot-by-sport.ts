// live_snapshots."bySport": one user's snapshot split by sport, stored compactly as
//
//   { "v": 1, "s": { "NBA": [netCents, winning, losing, tied, pending, awaitingGrade, graded], ... } }
//
// The array order is BY_SPORT_FIELDS and nothing else: the cron's SQL builds each array from it
// (server/data/live-snapshot-cron.ts, bySportArraySql) and decodeBySport reads it back from it, so no
// code anywhere indexes a position by hand. A change to the order or the fields is a new
// BY_SPORT_VERSION; decodeBySport refuses a version it doesn't know rather than misread it.
// Pure and client-safe.

export const BY_SPORT_VERSION = 1;

// Position i of every sport's array holds field i.
export const BY_SPORT_FIELDS = ["netCents", "winning", "losing", "tied", "pending", "awaitingGrade", "graded"] as const;

export type BySportField = (typeof BY_SPORT_FIELDS)[number];
export type SportSnapshot = Record<BySportField, number>;
export type BySportJson = { v: number; s: Record<string, number[]> };

export function encodeBySport(bySport: Record<string, SportSnapshot>): BySportJson {
  const s: Record<string, number[]> = {};
  for (const [sport, snap] of Object.entries(bySport)) s[sport] = BY_SPORT_FIELDS.map((f) => snap[f]);
  return { v: BY_SPORT_VERSION, s };
}

// The stored value back as named fields, or null for anything that isn't a version-1 value
// with a full array of integers per sport.
export function decodeBySport(raw: unknown): Record<string, SportSnapshot> | null {
  if (!raw || typeof raw !== "object") return null;
  const { v, s } = raw as Partial<BySportJson>;
  if (v !== BY_SPORT_VERSION || !s || typeof s !== "object") return null;
  const out: Record<string, SportSnapshot> = {};
  for (const [sport, arr] of Object.entries(s)) {
    if (!Array.isArray(arr) || arr.length !== BY_SPORT_FIELDS.length || !arr.every((n) => Number.isInteger(n))) return null;
    const snap = {} as SportSnapshot;
    BY_SPORT_FIELDS.forEach((f, i) => (snap[f] = arr[i]));
    out[sport] = snap;
  }
  return out;
}
