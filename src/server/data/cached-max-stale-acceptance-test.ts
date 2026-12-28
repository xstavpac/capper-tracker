// cachedByTag's maxStaleSeconds: a cap on how old a served copy may be.
//
// Prod finding (2026-12-28): after the site sat idle overnight, the first Dashboard load showed 175 pending picks and
// one refresh later 7. Next 14.2's unstable_cache returns an EXPIRED entry as is and rebuilds it in the background,
// with no limit on its age, and the stats pages (tag statsPages, cleared only by the user's own edits) relied on that
// TTL to catch up with grading and imports.
//
// What this pins:
//   1. A stamped copy within the cap but past its TTL is returned at once; the rebuild runs once behind it.
//   2. A copy older than the cap is NOT returned: the caller gets the rebuild's result, and the rebuild is the one
//      unstable_cache started for that stale hit - the callback runs ONCE (no extra read).
//   3. A failed rebuild of a too-old copy returns the old copy (as before the cap), not an error.
//   4. A miss stores the value stamped, under `${callback source}-${key}#stamped-[]` (its own key part: an unstamped
//      entry is never read as a stamped one, and a rollback never reads a stamped one).
//   5. Without the option nothing changes: the key is `${callback source}-${key}-[]` and the value is the raw one.
//   6. A cap below the TTL is refused (a copy past the cap must always have a rebuild running).
//   7. No Next cache context (bare scripts): the callback's own result.
//   8. The four stats-pages reads pass the cap.
//
// No database, no network. Run with:
//   npx tsx src/server/data/cached-max-stale-acceptance-test.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
  return {
    entries,
    invocationKeys,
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
    async set(cacheKey: string, data: { data: { body: string } }) {
      await sleep(30);
      entries.set(cacheKey, { body: data.data.body, stale: false });
    },
  };
}

type Store = { pendingRevalidates?: Record<string, Promise<unknown>> } & Record<string, unknown>;
function requestStore(incrementalCache: ReturnType<typeof fakeIncrementalCache>): Store {
  return { incrementalCache, urlPathname: "/dashboard", isStaticGeneration: false, fetchCache: undefined, isDraftMode: false, isOnDemandRevalidate: false };
}
async function inRequest<T>(store: Store, fn: () => Promise<T>): Promise<T> {
  return staticGenerationAsyncStorage.run(store as never, fn);
}
async function settleBackground(store: Store) {
  await Promise.allSettled(Object.values(store.pendingRevalidates ?? {}));
  await sleep(60);
}

const NOW = Date.parse("2026-12-28T06:01:00Z");
const MIN = 60_000;
const stampedBody = (at: number, v: unknown) => JSON.stringify({ __cachedAtMs: at, v });

async function main() {
  ({ staticGenerationAsyncStorage } = await import("next/dist/client/components/static-generation-async-storage.external"));
  ({ cachedByTag } = await import("./cached"));
  const opts = { maxStaleSeconds: 300, now: () => NOW };

  // ---- 1: within the cap, past the TTL ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(40);
      return { pending: 7 };
    };
    const key = "dashboard-summary:v2:u1";
    cache.entries.set(`${read.toString()}-${key}#stamped-[]`, { body: stampedBody(NOW - 2 * MIN, { pending: 9 }), stale: true });
    const got = await inRequest(store, () => cachedByTag(key, 60, read, ["stats-pages:u1"], opts));
    check("1: a 2-minute-old copy is returned at once", JSON.stringify(got) === JSON.stringify({ pending: 9 }), JSON.stringify(got));
    await settleBackground(store);
    check("1: its rebuild ran once behind it", runs === 1, `runs=${runs}`);
    check("1: the rebuild stored a stamped fresh value", cache.entries.get(`${read.toString()}-${key}#stamped-[]`)?.body === stampedBody(NOW, { pending: 7 }));
  }

  // ---- 2: older than the cap ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    let runs = 0;
    const read = async () => {
      runs++;
      await sleep(40);
      return { pending: 7 };
    };
    const key = "dashboard-summary:v2:u2";
    cache.entries.set(`${read.toString()}-${key}#stamped-[]`, { body: stampedBody(NOW - 5 * 3600_000, { pending: 175 }), stale: true });
    const [a, b] = await inRequest(store, () => Promise.all([cachedByTag(key, 60, read, ["stats-pages:u2"], opts), cachedByTag(key, 60, read, ["stats-pages:u2"], opts)]));
    check("2: a 5-hour-old copy is not shown: the caller gets the rebuild", JSON.stringify(a) === JSON.stringify({ pending: 7 }), JSON.stringify(a));
    check("2: a concurrent caller gets the same fresh value", JSON.stringify(b) === JSON.stringify({ pending: 7 }), JSON.stringify(b));
    await settleBackground(store);
    check("2: the callback ran ONCE (the rebuild was joined, not repeated)", runs === 1, `runs=${runs}`);
  }

  // ---- 3: the rebuild of a too-old copy fails ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    const read = async (): Promise<string> => {
      await sleep(10);
      throw new Error("db down");
    };
    const key = "capper-panels:v5:u3";
    cache.entries.set(`${read.toString()}-${key}#stamped-[]`, { body: stampedBody(NOW - 3600_000, "old"), stale: true });
    const origError = console.error;
    console.error = () => {};
    let got: unknown;
    let threw = false;
    try {
      got = await inRequest(store, () => cachedByTag(key, 60, read, [key], opts));
      await settleBackground(store);
    } catch {
      threw = true;
    } finally {
      console.error = origError;
    }
    check("3: a failed rebuild returns the old copy, not an error", !threw && got === "old", `threw=${threw} got=${JSON.stringify(got)}`);
  }

  // ---- 4: a miss ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    const read = async () => ({ total: 28967 });
    const key = "cappers-page:u4";
    const got = await inRequest(store, () => cachedByTag(key, 60, read, [key], opts));
    await settleBackground(store);
    check("4: a miss returns the plain value", JSON.stringify(got) === JSON.stringify({ total: 28967 }));
    const expected = `${read.toString()}-${key}#stamped-[]`;
    check("4: its own key part: `${source}-${key}#stamped-[]`", cache.invocationKeys.every((k) => k === expected), JSON.stringify(cache.invocationKeys));
    check("4: stored stamped with the read's start time", cache.entries.get(expected)?.body === stampedBody(NOW, { total: 28967 }));
  }

  // ---- 5: no option, nothing changes ----
  {
    const cache = fakeIncrementalCache();
    const store = requestStore(cache);
    const read = async () => ({ games: 3 });
    const key = "odds:nba:2026-12-28";
    await inRequest(store, () => cachedByTag(key, 3600, read));
    await settleBackground(store);
    const expected = `${read.toString()}-${key}-[]`;
    check("5: no option: key unchanged", cache.invocationKeys.every((k) => k === expected), JSON.stringify(cache.invocationKeys));
    check("5: no option: value stored unstamped", cache.entries.get(expected)?.body === JSON.stringify({ games: 3 }));
  }

  // ---- 6: a cap below the TTL ----
  {
    let threw = false;
    try {
      await cachedByTag("k6", 600, async () => 1, ["k6"], { maxStaleSeconds: 300 });
    } catch {
      threw = true;
    }
    check("6: maxStaleSeconds below revalidateSeconds is refused", threw);
  }

  // ---- 7: no Next cache context ----
  {
    const got = await cachedByTag("k7", 60, async () => ({ raw: true }), ["k7"], opts);
    check("7: outside a request: the callback's own result", JSON.stringify(got) === JSON.stringify({ raw: true }), JSON.stringify(got));
  }

  // ---- 8: the stats pages pass the cap ----
  {
    const root = join(__dirname, "..", "..", "..");
    for (const f of ["dashboard-summary.ts", "capper-panels.ts", "cappers-page-aggregates.ts", "capper-detail.ts"]) {
      const src = readFileSync(join(root, "src", "server", "data", f), "utf8");
      check(`8: ${f} passes maxStaleSeconds: STATS_PAGES_MAX_STALE_SECONDS`, src.includes("{ maxStaleSeconds: STATS_PAGES_MAX_STALE_SECONDS }"));
    }
    const { STATS_PAGES_MAX_STALE_SECONDS, DASHBOARD_REPORTS_CACHE_TTL_SECONDS } = await import("./stats");
    check("8: the cap is 5 minutes", STATS_PAGES_MAX_STALE_SECONDS === 300);
    check("8: the cap is at least the stats TTL", STATS_PAGES_MAX_STALE_SECONDS >= DASHBOARD_REPORTS_CACHE_TTL_SECONDS);
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
