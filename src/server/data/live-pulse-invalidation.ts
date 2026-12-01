// Invalidation for the Live tab's Picks Pulse rows (live-pulse-rows.ts), cached per user + slate day under
// cacheKeys.livePulseTag(userId, dayKey). Its OWN tag, not the dashboard one: the dashboard tag is busted by every
// grading pass (cron every 15 min, and page-view grading), and the Pulse does not need graded status - it settles
// pending picks on the live scores itself (computeLivePortfolio). So the tag is busted ONLY when the user's SET of
// today's picks, or a pick's pricing, changes: create / import / ingest-review approval / recipient copies,
// manual cancel or un-cancel, delete (one pick, or a capper's picks by cascade). See
// docs/cache-invalidation-contract.md, "The Picks Pulse rows (their own tag)".
//
// Only the CURRENT slate day's entry can be read again (the page reads easternDefaultDayKey(now)); an entry for a
// past day is never read, and one for a later day is not filled until that day is current - after this write. So a
// write busts the current day's tag, and only when one of the picks it touched is on that day (gameTimes); a caller
// that does not know the picks' times (a delete) passes nothing and busts it unconditionally.
import { revalidateTag } from "next/cache";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDateKey, easternDefaultDayKey } from "@/lib/dates";

// The slate day whose entry the write must clear, or null when none of the picks is on it. Pure.
export function livePulseDayToBust(gameTimes: Iterable<Date> | null | undefined, now: Date = new Date()): string | null {
  const day = easternDefaultDayKey(now);
  if (!gameTimes) return day;
  for (const t of Array.from(gameTimes)) if (easternDateKey(t) === day) return day;
  return null;
}

export function revalidateLivePulse(userId: string, gameTimes?: Iterable<Date> | null): void {
  const day = livePulseDayToBust(gameTimes);
  if (day) revalidateTag(cacheKeys.livePulseTag(userId, day));
}

// A manual status change alters the Pulse's pick SET only when it cancels a pick or brings one back from
// cancelled (the read leaves cancelled picks out). A manual WIN / LOSS / PUSH is grading: no bust.
export function statusChangeAltersPulseSet(previous: string, next: string): boolean {
  return (previous === "CANCELLED") !== (next === "CANCELLED");
}
