// The shared plumbing of the per-user pick reads held in the Data Cache: the /live board window (picks.ts
// boardPicksInWindow), the /picks list (getFilteredPicksForUser), summary and capper all-time records
// (picks-summary.ts), and the at-a-glance cards and Day consensus (picks-glance.ts).
//
// Every entry:
//   - is keyed by a cacheKeys.* key that holds the userId - cachedUserPickRead refuses a key without it, so one
//     user's rows can never be served to another;
//   - carries TWO tags: cacheKeys.picksTag(userId) and cacheKeys.dashboard(userId). Every pick write, capper write
//     and grading pass already busts dashboard(userId) (docs/cache-invalidation-contract.md lists each one, and
//     revalidateUserPickCaches busts both), so all of them clear these entries too - no writer can bust the
//     dashboard and leave these stale. The ev-check cron busts picksTag(userId) ALONE (revalidatePicksTagOnly), when
//     a visible +EV badge changes: the badge columns are in these rows and in no dashboard entry;
//   - lives at most USER_PICK_CACHE_TTL_SECONDS. That is the backstop for writers with no Next context (backfill
//     scripts, hand-run SQL) and matches the 5-min live-snapshots cron.
// See docs/cache-invalidation-contract.md, "Per-user pick reads".
import * as React from "react";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";

export const USER_PICK_CACHE_TTL_SECONDS = 300;

// OFF: the board window (~83 KB a load on prod, 11 billing units) and the /picks list (~185 KB, 23 units) read
// Postgres directly, deduped within a request. In the Data Cache each miss is a write at ~$4-6.40 per million 8 KB
// units, about 6x the Supabase egress of the same bytes, and a hit still costs ~0.6x of it: caching them only pays
// above ~94% hits, which a 300 s TTL with 15-minute grading busts won't reach (2026-12-07 estimate at 10k users:
// ~$560-900/month of Data Cache against ~$54/month of egress saved). The cached paths, keys, tags, busts and tests
// all stay; DATA_CACHE_BIG_PICK_READS=1 in the environment re-enables both (read per call, so tests cover both
// paths). The four small per-user caches (~1 unit each) are always on.
export function dataCacheBigPickReads(): boolean {
  return process.env.DATA_CACHE_BIG_PICK_READS === "1";
}

// `tags`: a private client's entries (viewer-scope.ts scopeTags) also carry the source account's two tags, so the
// source's busts clear them. Omitted: the user's own two tags, as before.
export function cachedUserPickRead<T>(userId: string, key: string, fn: () => Promise<T>, tags?: string[]): Promise<T> {
  if (!userId || !key.includes(`:${userId}`)) throw new Error("A per-user pick cache key must hold its userId: " + key);
  return cachedByTag(key, USER_PICK_CACHE_TTL_SECONDS, fn, tags ?? userPickReadTags(userId));
}

// The tags every per-user pick entry carries. Exported for the tests.
export function userPickReadTags(userId: string): string[] {
  return [cacheKeys.picksTag(userId), cacheKeys.dashboard(userId)];
}

// The Data Cache stores JSON: a Date comes back as its ISO string. Returns NEW rows with each named field turned back
// into a Date (a value already a Date - a fresh miss - is kept; null stays null). Never mutates `rows`: a cached
// result is shared by concurrent callers (cached.ts).
export function reviveDates<T extends object, K extends keyof T>(rows: readonly T[], fields: readonly K[]): T[] {
  return rows.map((r) => {
    let out: T | null = null;
    for (const f of fields) {
      const v = r[f] as unknown;
      if (typeof v === "string") {
        out ??= { ...r };
        (out as Record<K, unknown>)[f] = new Date(v);
      }
    }
    return out ?? r;
  });
}

// A short stable digest of an id set (order-insensitive), for keys over lists that can be hundreds of ids long.
// Two independent 32-bit hashes (FNV-1a and djb2) plus the count and length: no node: import (this module sits under
// pages whose graph must stay bundler-neutral). A collision could only mix two capper sets of the SAME user - the
// userId is in every key - and would need equal counts, equal lengths and both hashes equal.
export function idSetDigest(ids: readonly string[]): string {
  const s = Array.from(new Set(ids)).sort().join(",");
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    fnv = Math.imul(fnv ^ c, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) + c) >>> 0;
  }
  return `${new Set(ids).size}.${s.length}.${fnv.toString(36)}.${djb.toString(36)}`;
}

// The board window's bounds, widened outward to BOARD_WINDOW_BUCKET_MS boundaries (aligned to the 5-min live cron),
// so small differences in the cards' start times between two loads of one board still produce the same key. The rows
// read for the wide bounds are cut back to the exact ones in memory (the read is ordered, the cut is a filter), so
// the result is identical to reading the exact window. Never derived from "now": the bounds come only from the
// cards' start times. Pure.
export const BOARD_WINDOW_BUCKET_MS = 5 * 60_000;

export function boardWindowBounds(commenceTimes: readonly number[], driftMs: number): { fromMs: number; toMs: number; bucketFromMs: number; bucketToMs: number } {
  const fromMs = Math.min(...commenceTimes) - driftMs;
  const toMs = Math.max(...commenceTimes) + driftMs;
  return {
    fromMs,
    toMs,
    bucketFromMs: Math.floor(fromMs / BOARD_WINDOW_BUCKET_MS) * BOARD_WINDOW_BUCKET_MS,
    bucketToMs: Math.ceil(toMs / BOARD_WINDOW_BUCKET_MS) * BOARD_WINDOW_BUCKET_MS,
  };
}

// React's per-request cache() where the bundler provides it (Next's app runtime); a pass-through elsewhere (the
// react package a bare tsx test loads has no cache export). Shares one call's promise among identical calls within
// ONE request only - never across requests or users.
type AnyAsync = (...args: never[]) => Promise<unknown>;
const reactCache: <F extends AnyAsync>(fn: F) => F =
  (React as unknown as { cache?: <F extends AnyAsync>(fn: F) => F }).cache ?? (<F extends AnyAsync>(fn: F) => fn);

export function perRequest<F extends AnyAsync>(fn: F): F {
  return reactCache(fn);
}
