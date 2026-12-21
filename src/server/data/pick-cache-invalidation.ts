// Invalidation for the per-user reads built from a user's pick rows (user-pick-caches.ts, tag picksTag(userId)) and
// the dashboard entries (tag dashboard(userId)). See docs/cache-invalidation-contract.md, "Per-user pick reads".
//
// - revalidateUserPickCaches(userIds): a pick or capper write, or a grading pass. Busts picks:<u> AND dashboard:<u>
//   for each DISTINCT user, once. A batch job (the grade-picks cron, a grading pass) collects the users whose picks it
//   actually changed and calls this once per run, never once per pick.
// - revalidatePicksTagOnly(userIds): the ev-check cron, when a pick's visible +EV badge changed. The badge columns are
//   in the board and /picks rows but in no dashboard entry, so the dashboard tag is left alone.
//
// Both are no-ops outside a Next request/route context (a bare script, a tsx acceptance test): Next's revalidateTag
// throws "static generation store missing" there, and such a caller has no Data Cache to clear - the entries' 300 s
// TTL covers it. Any other error is rethrown.
import { revalidateTag } from "next/cache";
import { cacheKeys } from "@/lib/cache-keys";

const NO_STORE = "static generation store missing";

function bust(tag: string): void {
  try {
    revalidateTag(tag);
  } catch (err) {
    if (err instanceof Error && err.message.includes(NO_STORE)) return;
    throw err;
  }
}

function distinct(userIds: Iterable<string> | string): string[] {
  return typeof userIds === "string" ? [userIds] : Array.from(new Set(Array.from(userIds)));
}

// The tags a pick / capper write or a grading pass busts for one user. Exported for the tests.
export function userPickCacheTags(userId: string): string[] {
  return [cacheKeys.picksTag(userId), cacheKeys.dashboard(userId)];
}

export function revalidateUserPickCaches(userIds: Iterable<string> | string): void {
  for (const id of distinct(userIds)) for (const tag of userPickCacheTags(id)) bust(tag);
}

// The user's own edits (server/actions/picks.ts, server/actions/cappers.ts): also clear the slow stats pages, so the
// person who just changed something sees it on the next load. Background writers never call this - see
// cacheKeys.statsPages.
export function revalidateUserStatsPages(userIds: Iterable<string> | string): void {
  for (const id of distinct(userIds)) bust(cacheKeys.statsPages(id));
}

export function revalidatePicksTagOnly(userIds: Iterable<string> | string): void {
  for (const id of distinct(userIds)) bust(cacheKeys.picksTag(id));
}
