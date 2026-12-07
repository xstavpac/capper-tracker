// Invalidation for the Live tab's Picks Pulse rows (live-pulse-rows.ts), cached per user + slate day under
// cacheKeys.livePulseTag(userId, dayKey). Its OWN tag, not the dashboard one, busted when the user's SET of today's
// picks, a pick's pricing, or a pick's GRADE changes:
//   - set / pricing: create / import / ingest-review approval / recipient copies, manual cancel or un-cancel, delete
//     (one pick, or a capper's picks by cascade);
//   - grade: the grade-picks cron (every user whose pick status changed), page-view grading (gradeDuePicksAction and
//     the ingest-review "grade if started"), a manual WIN / LOSS / PUSH (and the copies it carries to), and a manual
//     MLP leg grade that re-settles its pick.
// Grades matter because the Pulse's chart counts (Winning / Losing / Pending / Awaiting grade / graded today) come from
// the rows' stored status: without the bust a pick graded on /picks would still read "Awaiting grade" here for up to
// the 15 min TTL. A bust costs no read; the next Live load re-reads the one small statement it would have read at the
// TTL anyway. See docs/cache-invalidation-contract.md, "The Picks Pulse rows (their own tag)".
//
// Only the CURRENT slate day's entry can be read again (the page reads easternDefaultDayKey(now)); an entry for a
// past day is never read, and one for a later day is not filled until that day is current - after this write. So a
// write busts the current day's tag, and only when one of the picks it touched is on that day (gameTimes); a caller
// that does not know the picks' times (a delete, a grading pass) passes nothing and busts it unconditionally.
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

// A grading pass changed these users' picks (the times are not at hand): bust each one's current slate entry.
export function revalidateLivePulseAfterGrading(userIds: Iterable<string>): void {
  for (const id of Array.from(userIds)) revalidateLivePulse(id);
}

// A manual status change alters the Pulse whenever the status actually changes: a cancel / un-cancel changes its
// pick set (the read leaves cancelled picks out), and a manual WIN / LOSS / PUSH (or back to PENDING) changes the
// rows' status, which the chart's counts read.
export function statusChangeAltersPulse(previous: string, next: string): boolean {
  return previous !== next;
}
