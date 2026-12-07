// What an ev-check recheck changes, as the cron needs to know it (server/data/ev-check.ts):
//   - evUpdateChangesStoredValue: whether the write would change any stored column at all. A write that changes
//     nothing is skipped.
//   - evBadgeVisiblyChanged: whether the +EV badge a user SEES changes - it appears, disappears, changes state, or the
//     number / struck number / tooltip lines change. Only then is the user's picks:<userId> cache tag busted (the
//     badge columns are in the cached board and /picks rows). The tooltip's "checked at" time alone does NOT count:
//     the cached rows' 300 s TTL refreshes it within 5 minutes.
// Pure.
import { evBadgeData, evBadgeView, type EvBadgeColumns } from "@/lib/ev-badge";
import type { EvUpdate } from "@/lib/ev-recheck";

// The EV columns of a pick before the recheck (the claim's RETURNING; the claim itself only stamps evT20DoneAt /
// evT2DoneAt, which are never in a cached row).
export type EvPriorColumns = EvBadgeColumns & {
  evClosePct: number | null;
  evUnavailableReason: string | null;
};

const sameValue = (a: unknown, b: unknown): boolean => {
  const norm = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v ?? null);
  return norm(a) === norm(b);
};

export function evUpdateChangesStoredValue(prior: EvPriorColumns, update: Partial<EvUpdate>): boolean {
  return (Object.keys(update) as (keyof EvUpdate)[]).some((k) => update[k] !== undefined && !sameValue((prior as Record<string, unknown>)[k], update[k]));
}

// The pick's EV columns once the update is applied.
export function applyEvUpdate(prior: EvPriorColumns, update: Partial<EvUpdate>): EvPriorColumns {
  const out: EvPriorColumns = { ...prior };
  for (const [k, v] of Object.entries(update)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

// The badge as rendered, minus the "checked at" time (the component formats evCheckedAt itself; evBadgeView never
// reads it). null = no badge.
export function visibleEvBadge(cols: EvBadgeColumns, pick: { betType: string; line: number | null }): string | null {
  const view = evBadgeView(evBadgeData({ ...cols, evCheckedAt: null, betType: pick.betType, line: pick.line }));
  return view ? JSON.stringify(view) : null;
}

export function evBadgeVisiblyChanged(prior: EvPriorColumns, update: Partial<EvUpdate>, pick: { betType: string; line: number | null }): boolean {
  return visibleEvBadge(prior, pick) !== visibleEvBadge(applyEvUpdate(prior, update), pick);
}
