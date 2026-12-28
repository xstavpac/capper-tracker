import { unstable_cache } from "next/cache";

// unstable_cache keyed + tagged by one string, with a graceful fallback for
// contexts that have no Next incremental cache (bare scripts, the tsx
// acceptance tests) - there it rejects with an "incrementalCache missing"
// invariant, so we just run `fn` directly. Real traffic (Server Component
// renders, Route Handlers) always has the context and gets the cache.
//
// Invalidate with revalidateTag(key) from the mutation paths; `revalidate`
// is only a backstop.
//
// `key` is the cache identity (Next keys on the callback's source text plus
// this string, and a callback closing over different variables has identical
// source text, so anything that varies the result must be in `key`). `tags`
// defaults to [key]; pass it when several differently-keyed entries must be
// invalidated by one existing tag.
//
// Single-flight: concurrent calls for the same `key` on one instance share one
// in-flight promise. unstable_cache does not collapse concurrent misses on its
// own - N callers that all find the entry cold each run `fn`, i.e. N identical
// DB reads (a 175-line catalog import read one OddsSnapshot row 137 times this
// way). The entry is dropped the moment the promise settles, fulfilled or
// rejected, so this adds no TTL of its own: errors are never cached, and a read
// that starts after a revalidateTag still goes to the (now invalidated) Data
// Cache. Per instance only - two instances missing at once still read twice.
//
// Two consequences for callers: joiners get the SAME object the first caller
// gets (treat every result as read-only - see cached-single-flight-acceptance-
// test.ts), and a joiner's own `fn` does not run (page-grading.ts's window claim
// relies on exactly that: only the caller whose callback ran has the claim).
//
// Stale entries: past its `revalidate`, unstable_cache returns the stale value at
// once and runs the callback in the background - a new background run on EVERY
// stale hit (Next 14.2 overwrites store.pendingRevalidates[key], it never joins
// one). By then the in-flight entry above is gone (the stale value came back
// immediately), so two calls a few ms apart in one request each read the DB
// (prod, 2026-12-03: the same sport's odds snapshot read twice, 16-190 ms apart,
// under one request id). So the callback itself is single-flighted per key too
// (runningCallbacks): a background run already going on this instance is joined.
// Like the entry above, it is dropped the moment it settles. The wrapper reports
// the caller's own source text and name, so the key Next derives from the
// callback (`${cb.toString()}-${keyParts}`) is byte-for-byte what it was, and no
// existing Data Cache entry is orphaned (cached-stale-revalidate-acceptance-test.ts).
const inFlight = new Map<string, Promise<unknown>>();
const runningCallbacks = new Map<string, Promise<unknown>>();

// `source`: the function whose source text and name the wrapper reports (the caller's own callback). Defaults to
// `fn`; differs only when `fn` wraps it (the stamped callback below).
function singleFlightCallback<T>(key: string, fn: () => Promise<T>, source: () => Promise<unknown> = fn): () => Promise<T> {
  const shared = (): Promise<T> => {
    const running = runningCallbacks.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = fn().finally(() => {
      if (runningCallbacks.get(key) === p) runningCallbacks.delete(key);
    });
    runningCallbacks.set(key, p);
    return p;
  };
  Object.defineProperty(shared, "toString", { value: () => source.toString() });
  Object.defineProperty(shared, "name", { value: source.name });
  return shared;
}

// A cap on how old a served copy may be (`maxStaleSeconds`). Without one, unstable_cache serves an expired entry
// however old it is: after the site sat idle for hours, the first visit showed the hours-old copy and only the next
// load showed the rebuild (2026-12-28: the Dashboard read 175 pending on first load, 7 after one refresh).
//
// With a cap, the entry is stored stamped with the time its read started ({ [STAMP]: ms, v: value }), under its own
// key part (`${key}#stamped`), so an unstamped entry is never read as a stamped one, and code from before this change
// (a rollback) never reads a stamped one. On a hit:
//   - the copy is within the cap: returned at once, exactly as before (an expired one is still rebuilt behind it);
//   - the copy is older than the cap: the caller waits for the rebuild that unstable_cache has ALREADY started for
//     this stale hit (it calls the callback before returning the stale value, and the callback is single-flighted in
//     runningCallbacks), and gets its result. No extra read: that rebuild runs either way. If it fails, the old copy
//     is returned, as before.
// The cap must be at least `revalidateSeconds`: a copy past the cap is then always past its TTL, so a rebuild is
// always running for it.
const STAMP = "__cachedAtMs";
type Stamped<T> = { [STAMP]: number; v: T };

function isStamped<T>(x: unknown): x is Stamped<T> {
  return typeof x === "object" && x !== null && typeof (x as Record<string, unknown>)[STAMP] === "number" && "v" in (x as object);
}

export type CachedByTagOptions = { maxStaleSeconds?: number; now?: () => number };

export function cachedByTag<T>(
  key: string,
  revalidateSeconds: number,
  fn: () => Promise<T>,
  tags: string[] = [key],
  options: CachedByTagOptions = {}
): Promise<T> {
  const { maxStaleSeconds } = options;
  if (maxStaleSeconds !== undefined && !(maxStaleSeconds >= revalidateSeconds)) {
    throw new Error(`cachedByTag ${key}: maxStaleSeconds (${maxStaleSeconds}) must be at least revalidateSeconds (${revalidateSeconds})`);
  }
  const flightKey = maxStaleSeconds === undefined ? key : `${key}#stamped`;
  const pending = inFlight.get(flightKey) as Promise<T> | undefined;
  if (pending) return pending;

  const promise = (maxStaleSeconds === undefined ? runPlain(key, revalidateSeconds, fn, tags) : runStamped(flightKey, revalidateSeconds, fn, tags, maxStaleSeconds, options.now ?? Date.now))
    .finally(() => {
      if (inFlight.get(flightKey) === promise) inFlight.delete(flightKey);
    });
  inFlight.set(flightKey, promise);
  return promise;
}

function withoutCacheFallback<T>(p: Promise<T>, fallback: () => Promise<T>): Promise<T> {
  return p.catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("incrementalCache")) return fallback();
    throw err;
  });
}

function runPlain<T>(key: string, revalidateSeconds: number, fn: () => Promise<T>, tags: string[]): Promise<T> {
  const run = unstable_cache(singleFlightCallback(key, fn), [key], { tags, revalidate: revalidateSeconds });
  return withoutCacheFallback(run(), fn);
}

async function runStamped<T>(stampedKey: string, revalidateSeconds: number, fn: () => Promise<T>, tags: string[], maxStaleSeconds: number, now: () => number): Promise<T> {
  const stamped = async (): Promise<Stamped<T>> => {
    const at = now();
    return { [STAMP]: at, v: await fn() };
  };
  const callback = singleFlightCallback(stampedKey, stamped, fn);
  const run = unstable_cache(callback, [stampedKey], { tags, revalidate: revalidateSeconds });
  const got = await withoutCacheFallback<Stamped<T> | T>(run(), fn);
  if (!isStamped<T>(got)) return got as T; // no Next cache context: fn's own result
  if (now() - got[STAMP] <= maxStaleSeconds * 1000) return got.v;
  // Too old to show: wait for the rebuild this stale hit started (see above).
  const rebuilding = runningCallbacks.get(stampedKey) as Promise<Stamped<T>> | undefined;
  if (!rebuilding) return got.v;
  try {
    const fresh = await rebuilding;
    return isStamped<T>(fresh) ? fresh.v : got.v;
  } catch {
    return got.v;
  }
}
