// A missing yesterday row must never be cached: getYesterdayOddsForSport runs before the row exists, the row is
// then written with NO revalidateTag (the on-demand seed straddling ET midnight), and the next read returns the
// games. Once the row has been read, it is cached as before.
//
// No database, no network: prisma.$queryRaw is stubbed, and a fake incremental cache stands in for Vercel's Data
// Cache so the real unstable_cache decides what gets stored (as cached-stale-revalidate-acceptance-test.ts). Run:
//   npx tsx src/server/data/yesterday-odds-missing-row-acceptance-test.ts
import { AsyncLocalStorage } from "node:async_hooks";

// Next's request-store module throws without this global, so the modules under test are imported inside main.
(globalThis as unknown as { AsyncLocalStorage: typeof AsyncLocalStorage }).AsyncLocalStorage = AsyncLocalStorage;

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

async function main() {
  const { staticGenerationAsyncStorage } = await import("next/dist/client/components/static-generation-async-storage.external");
  const { prisma } = await import("@/lib/prisma");
  const { getYesterdayOddsForSport } = await import("./odds");

  // The row, as getBoardGamesProjection's query sees it: no result row until it is written.
  let row: { id: string }[] | null = null;
  let reads = 0;
  (prisma as unknown as { $queryRaw: () => Promise<unknown> }).$queryRaw = async () => {
    reads++;
    return row === null ? [] : [{ games: row }];
  };

  const entries = new Map<string, string>();
  const incrementalCache = {
    isOnDemandRevalidate: false,
    fetchCacheKey: async (k: string) => k,
    get: async (k: string) => {
      const body = entries.get(k);
      return body === undefined ? null : { isStale: false, value: { kind: "FETCH", data: { headers: {}, body, status: 200, url: "" } } };
    },
    set: async (k: string, data: { data: { body: string } }) => {
      entries.set(k, data.data.body);
    },
  };
  const read = () =>
    staticGenerationAsyncStorage.run(
      { incrementalCache, urlPathname: "/live", isStaticGeneration: false, isDraftMode: false, isOnDemandRevalidate: false } as never,
      () => getYesterdayOddsForSport("basketball_nba")
    );
  const ids = (games: { id: string }[]) => games.map((g) => g.id).join(",");

  const before = await read();
  check("no row yet -> []", before.length === 0, ids(before));
  check("the missing row stored nothing", entries.size === 0, `entries=${entries.size}`);

  row = [{ id: "g1" }, { id: "g2" }];
  const after = await read();
  check("row written (no revalidateTag) -> the next read returns its games", ids(after) === "g1,g2", ids(after));

  const readsSoFar = reads;
  const again = await read();
  check("a found row is cached: no further DB read", ids(again) === "g1,g2" && reads === readsSoFar, `reads=${reads}`);
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
