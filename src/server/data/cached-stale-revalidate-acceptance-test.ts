// cachedByTag inside a real App Router request context: the paths unstable_cache
// takes AFTER cachedByTag's own single-flight has already let go.
//
// Prod finding (2026-12-03, Vercel logs): the same request read the same sport's
// odds snapshot twice, 16-190 ms apart ("[getOddsForSport] snapshot read from db"
// twice under one request id, 6 of 162 reads in 3 days). Cause, from Next
// 14.2's unstable-cache.js: on a STALE entry it returns the stale value at once
// and runs the callback in the background - and it starts a new background run on
// EVERY stale hit (store.pendingRevalidates[invocationKey] is overwritten, never
// joined). cachedByTag's in-flight map is already empty by then (the stale value
// came back immediately), so two calls a few ms apart each started their own DB
// read.
//
// What this pins:
//   1. Two stale hits on one key, back to back: both get the stale value, the
//      callback runs ONCE (it ran twice before the fix).
//   2. Two stale hits on different keys still run their own callbacks.
//   3. The cache key Next builds is unchanged: the invocation key still starts
//      with the caller's own callback source text, then "-" + the key - so the fix
//      does not orphan any existing Data Cache entry.
//   4. A miss (no entry) still runs the callback and stores its result; concurrent
//      misses still run it once (cachedByTag's existing single-flight).
//   5. A rejected background run is not held: the next stale hit runs again.
//
// No database, no network. A fake incremental cache stands in for Vercel's Data
// Cache; the request store is the same AsyncLocalStorage Next's unstable_cache
// reads. Run with:
//   npx tsx src/server/data/cached-stale-revalidate-acceptance-test.ts
import { AsyncLocalStorage } from "node:async_hooks";

// Next's server runtime installs this global before any app code loads; its
// request-store module throws without it. So the modules below are imported
// only after it is set (inside main).
(globalThis as unknown as { AsyncLocalStorage: typeof AsyncLocalStorage }).AsyncLocalStorage = AsyncLocalStorage;
type StorageModule = typeof import("next/dist/client/components/static-generation-async-storage.external");
let staticGenerationAsyncStorage: StorageModule["staticGenerationAsyncStorage"];
let cachedByTag: typeof import("./cached").cachedByTag;

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Entry = { body: string; stale: boolean };
function fakeIncrementalCache() {
  const entries = new Map<string, Entry>();
  const invocationKeys: string[] = [];
  const sets: string[] = [];
  return {
    entries,
    invocationKeys,
    sets,
    isOnDemandRevalidate: false,
    async fetchCacheKey(invocationKey: string) {
      invocationKeys.push(invocationKey);
      return invocationKey;
    },
    async get(cacheKey: string) {
      const e = entries.get(cacheKey);
      if (!e) return null;
      return { isStale: e.stale, value: { kind: "FETCH", data: { headers: {}, body: e.body, status: 200, url: "" } } };
    },
    // Like the real Data Cache, the write lands a little after the read returns.
    async set(cacheKey: string, data: { data: { body: string } }) {
      await sleep(30);
      sets.push(cacheKey);
      entries.set(cacheKey, { body: data.data.body, stale: false });
    },
  };
}

type Store = { pendingRevalidates?: Record<string, Promise<unknown>> } & Record<string, unknown>;
function requestStore(incrementalCache: ReturnType<typeof fakeIncrementalCache>): Store {
  return { incrementalCache, urlPathname: "/api/ingest/telegram", isStaticGeneration: false, fetchCache: undefined, isDraftMode: false, isOnDemandRevalidate: false };
}
async function inRequest<T>(store: Store, fn: () => Promise<T>): Promise<T> {
  return staticGenerationAsyncStorage.run(store as never, fn);
}
async function settleBackground(store: Store) {
  await Promise.allSettled(Object.values(store.pendingRevalidates ?? {}));
  await sleep(60); // the fake set's own delay
}

async function main() {
  ({ staticGenerationAsyncStorage } = await import("next/dist/client/components/static-generation-async-storage.external"));
  ({ cachedByTag } = await import("./cached"));

  // ---- 1 + 3: two stale hits on one key, back to back ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(40); // a DB read
      return { games: ["fresh"] };
    };
    const key = "odds:basketball_ncaab:2026-12-03";
    // Seed a stale entry under the exact key Next will build for this callback.
    const expectedInvocation = `${read.toString()}-${key}-[]`;
    cache.entries.set(expectedInvocation, { body: JSON.stringify({ games: ["stale"] }), stale: true });

    const [a, b] = await inRequest(store, async () => {
      const first = await cachedByTag(key, 3600, read);
      await sleep(5); // the second resolver step of the same request
      const second = await cachedByTag(key, 3600, read);
      return [first, second];
    });
    check("stale hit 1 returns the stale value", JSON.stringify(a) === JSON.stringify({ games: ["stale"] }));
    check("stale hit 2 returns the stale value", JSON.stringify(b) === JSON.stringify({ games: ["stale"] }));
    await settleBackground(store);
    check("two stale hits on one key run the callback ONCE", runs === 1, `runs=${runs}`);
    check("the background run refreshed the entry", cache.entries.get(expectedInvocation)?.body === JSON.stringify({ games: ["fresh"] }));
    check(
      "cache key unchanged: invocation key is `${callback source}-${key}-[]`",
      cache.invocationKeys.length > 0 && cache.invocationKeys.every((k) => k === expectedInvocation),
      JSON.stringify(cache.invocationKeys.slice(0, 1))
    );
  }

  // ---- 2: different keys keep their own runs ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(20);
      return 1;
    };
    for (const k of ["k:a", "k:b"]) cache.entries.set(`${read.toString()}-${k}-[]`, { body: "0", stale: true });
    await inRequest(store, async () => {
      await cachedByTag("k:a", 60, read);
      await cachedByTag("k:b", 60, read);
    });
    await settleBackground(store);
    check("stale hits on two different keys run two callbacks", runs === 2, `runs=${runs}`);
  }

  // ---- 4: misses ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(20);
      return "v";
    };
    const results = await inRequest(store, () => Promise.all([cachedByTag("m", 60, read), cachedByTag("m", 60, read), cachedByTag("m", 60, read)]));
    check("concurrent misses: every caller gets the value", results.every((r) => r === "v"));
    check("concurrent misses: callback ran once", runs === 1, `runs=${runs}`);
    await sleep(60);
    check("a miss stores its result", cache.sets.length === 1, `sets=${cache.sets.length}`);
    const again = await inRequest(store, () => cachedByTag("m", 60, read));
    check("after the write lands, the next call is a hit (no run)", again === "v" && runs === 1, `runs=${runs}`);
  }

  // ---- 5: a failed background run is not held ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(10);
      if (runs === 1) throw new Error("db down");
      return "ok";
    };
    cache.entries.set(`${read.toString()}-f-[]`, { body: JSON.stringify("old"), stale: true });
    const origError = console.error;
    console.error = () => {}; // unstable_cache logs the swallowed background error
    try {
      await inRequest(store, () => cachedByTag("f", 60, read));
      await settleBackground(store);
      await inRequest(store, () => cachedByTag("f", 60, read));
      await settleBackground(store);
    } finally {
      console.error = origError;
    }
    check("a rejected background run is dropped: the next stale hit runs again", runs === 2, `runs=${runs}`);
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
