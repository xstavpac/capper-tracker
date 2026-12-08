// Parity of the cached per-user pick reads with the direct reads they wrap, through a Data Cache that stores JSON like
// the real one (user-pick-caches.ts):
//
//   A. Board window (getPicksForGames / getPicksForGame): the cached read of the 5-min-bucketed window, cut back to
//      the exact window, returns exactly the rows (same ids, same order, same BOARD_PICK_SELECT columns) the exact
//      read returns - picks on the drift edges included, picks inside the bucket but outside the window excluded. A
//      second call is served from the cache and is identical, with real Dates (gameTime, datePosted, evCheckedAt).
//   B. /picks list (getFilteredPicksForUser): cached == loadFilteredPicksForUser, FILTERED_PICK_SELECT columns, Dates
//      revived (gameTime, gradedAt, evCheckedAt), on a miss and on a hit.
//   C. Summary, capper all-time records, at-a-glance winners / losers, Day consensus: cached == direct, miss and hit.
//   D. Isolation: a second user with the same parameters gets their own rows; after a pick write's bust
//      (revalidateUserPickCaches) the next read is fresh and shows the write.
//
// Column trims: this PR changes no column list. The board window keeps BOARD_PICK_SELECT (pinned by
// board-picks-window-parity-acceptance-test.ts), the roster keeps its 4 columns (capper-roster-acceptance-test.ts),
// and the final-score state read is in grading.ts (report only).
//
// DB-backed and WRITING: its own users / cappers / picks (ids prefixed `__UserPickCaches__`), deleted by id at the
// end. Refuses to run unless DATABASE_URL is local.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/user-pick-caches-db-parity-acceptance-test.ts
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type Entry = { json: string; tags: string[] };
const store = new Map<string, Entry>();
let loads = 0;
const nextCache = {
  unstable_cache:
    <T>(fn: () => Promise<T>, keyParts: string[], opts: { tags: string[] }) =>
    async (): Promise<T> => {
      const key = keyParts.join("|");
      const hit = store.get(key);
      if (hit) return JSON.parse(hit.json) as T;
      loads++;
      const v = await fn();
      store.set(key, { json: JSON.stringify(v), tags: opts.tags });
      return v;
    },
  revalidateTag: (tag: string) => {
    for (const [k, e] of Array.from(store.entries())) if (e.tags.includes(tag)) store.delete(k);
  },
  revalidatePath: () => {},
};
const nc = require.resolve("next/cache");
require.cache[nc] = { id: nc, filename: nc, loaded: true, exports: nextCache } as unknown as NodeJS.Module;

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
// Deep equality where a Date and its ISO string are NOT equal (a hit must hand back real Dates).
const typed = (v: unknown): string =>
  JSON.stringify(v, function (this: Record<string, unknown>, k: string, val: unknown) {
    const raw = k === "" ? val : this[k];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return { $map: Array.from(raw.entries()) };
    return val;
  });
function same(label: string, got: unknown, want: unknown) {
  const g = typed(got);
  const w = typed(want);
  check(label, g === w, g.length < 600 ? `${g} !== ${w}` : "(long)");
}

const PREFIX = "__UserPickCaches__";
const HOUR = 3600_000;

async function main() {
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost.");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { getPicksForGames, getPicksForGame, getFilteredPicksForUser, loadFilteredPicksForUser, loadBoardWindowRows, BOARD_PICK_SELECT, FILTERED_PICK_SELECT } = await import("@/server/data/picks");
  const { getPicksSummary, loadPicksSummary, getCapperAllTimeRecords, loadCapperAllTimeRecords } = await import("@/server/data/picks-summary");
  const { getDayWinnersAndLosers, loadDayWinnersAndLosers, getDayConsensus, loadDayConsensus } = await import("@/server/data/picks-glance");
  const { revalidateUserPickCaches } = await import("@/server/data/pick-cache-invalidation");
  const { MAX_GAME_TIME_DRIFT_MS } = await import("@/server/data/grading");
  const { easternDateKey } = await import("@/lib/dates");

  const users = [PREFIX + "u1", PREFIX + "u2"];
  let createdSport: string | null = null;
  const cleanup = async () => {
    for (const u of users) {
      await prisma.pick.deleteMany({ where: { userId: u } });
      await prisma.capper.deleteMany({ where: { userId: u } });
      await prisma.user.deleteMany({ where: { id: u } });
    }
    if (createdSport) await prisma.sport.deleteMany({ where: { id: createdSport } });
  };
  await cleanup();
  try {
    let sport = await prisma.sport.findUnique({ where: { name: "NHL" } });
    if (!sport) {
      sport = await prisma.sport.create({ data: { name: "NHL" } });
      createdSport = sport.id;
    }
    // A start time 2 min past a 5-min boundary, so the bucket is strictly wider than the window on both sides.
    const start = new Date(Math.floor(Date.now() / 300_000) * 300_000 + 2 * 60_000 + 24 * HOUR);
    const home = "Boston Bruins";
    const away = "Toronto Maple Leafs";
    const ids: Record<string, string[]> = {};
    for (const [i, u] of users.entries()) {
      await prisma.user.create({ data: { id: u, supabaseId: `${u}-sb`, email: `${u}@example.invalid` } });
      const cA = await prisma.capper.create({ data: { id: `${u}-cA`, userId: u, name: `Alpha ${i}`, source: "OTHER", colorTag: "#123456", isFavorite: true } });
      const cB = await prisma.capper.create({ data: { id: `${u}-cB`, userId: u, name: `Bravo ${i}`, source: "OTHER" } });
      const at = (ms: number) => new Date(start.getTime() + ms);
      const rows = [
        { k: "center", capper: cA.id, gameTime: at(0), status: "WIN" as const, ev: true },
        { k: "earlyEdge", capper: cB.id, gameTime: at(-MAX_GAME_TIME_DRIFT_MS), status: "LOSS" as const, ev: false },
        { k: "lateEdge", capper: cA.id, gameTime: at(MAX_GAME_TIME_DRIFT_MS), status: "PENDING" as const, ev: false },
        // Inside the 5-min bucket, outside the exact window: read by the bucket, never returned.
        { k: "bucketOnlyEarly", capper: cB.id, gameTime: at(-MAX_GAME_TIME_DRIFT_MS - 60_000), status: "WIN" as const, ev: false },
        { k: "bucketOnlyLate", capper: cA.id, gameTime: at(MAX_GAME_TIME_DRIFT_MS + 60_000), status: "PUSH" as const, ev: false },
      ];
      ids[u] = [];
      for (const [n, r] of rows.entries()) {
        const p = await prisma.pick.create({
          data: {
            id: `${u}-p${n}-${r.k}`,
            userId: u,
            capperId: r.capper,
            sportId: sport.id,
            homeTeam: home,
            awayTeam: away,
            betType: "MONEYLINE",
            betDetail: `${home} ML`,
            pickedSide: "HOME",
            odds: -120 + n * 10,
            units: 1 + i,
            gameTime: r.gameTime,
            status: r.status,
            gradedAt: r.status === "PENDING" ? null : new Date(r.gameTime.getTime() + 3 * HOUR),
            ...(r.ev ? { evStatus: "positive", evImportPct: 3.4, evCurrentPct: 3.9, evFairProb: 0.55, evSource: "pinnacle", evCheckedAt: new Date(start.getTime() - HOUR), evSharpOdds: -130 } : {}),
          },
          select: { id: true },
        });
        ids[u].push(p.id);
      }
    }
    const [u1, u2] = users;
    const game = { homeTeam: home, awayTeam: away, commenceTime: start };

    // ---- A. board window ----
    // Default (switch off): a direct read of the exact window, nothing written to the Data Cache.
    delete process.env.DATA_CACHE_BIG_PICK_READS;
    store.clear();
    loads = 0;
    const directBoard = await getPicksForGames(u1, "NHL", [game]);
    const directList = await getFilteredPicksForUser(u1, { startDateKey: easternDateKey(start), endDateKey: easternDateKey(start) });
    check("A0: with the switch off the board and list write no board/list entry", !Array.from(store.keys()).some((k) => k.includes("board-window") || k.includes("picks-list")), Array.from(store.keys()).join(","));
    // The cached paths below run with the switch on, so they keep working for a later re-enable.
    process.env.DATA_CACHE_BIG_PICK_READS = "1";
    store.clear();
    loads = 0;
    const exact = await loadBoardWindowRows(u1, sport.id, start.getTime() - MAX_GAME_TIME_DRIFT_MS, start.getTime() + MAX_GAME_TIME_DRIFT_MS);
    const miss = await getPicksForGames(u1, "NHL", [game]);
    const loadsAfterMiss = loads;
    const hit = await getPicksForGames(u1, "NHL", [game]);
    const strip = (rows: { capper: unknown }[]) => rows.map(({ capper: _c, ...r }) => r);
    same("A: the exact read has the center and both drift edges, not the bucket-only picks", exact.map((r) => r.id.split("-").pop()), ["earlyEdge", "center", "lateEdge"]);
    same("A: a miss returns exactly the exact read's rows (ids, order, columns)", strip(miss[0]), exact);
    same("A: a hit (from the JSON cache) is identical, Dates and all", hit, miss);
    same("A0: the direct (switch-off) board equals the cached one", directBoard, miss);
    check("A: the hit's dates are real Dates", hit[0].every((r) => r.gameTime instanceof Date && r.datePosted instanceof Date) && hit[0].some((r) => r.evCheckedAt instanceof Date));
    check("A: the second call is served from the cache (no new load)", loads === loadsAfterMiss && loadsAfterMiss > 0, `loads=${loads}, after miss=${loadsAfterMiss}`);
    check("A: the row columns are BOARD_PICK_SELECT's (plus the capper)", Object.keys(hit[0][0]).sort().join() === [...Object.keys(BOARD_PICK_SELECT), "capper"].sort().join());
    same("A: capper joined from the roster", hit[0].find((r) => r.id.endsWith("center"))?.capper, { name: "Alpha 0", colorTag: "#123456", isFavorite: true });
    const single = await getPicksForGame(u1, { sportName: "NHL", ...game });
    same("A: getPicksForGame (game detail) agrees", single.map((r) => r.id), miss[0].map((r) => r.id));
    const other = await getPicksForGames(u2, "NHL", [game]);
    check("A: user 2 gets only their own picks", other[0].length === 3 && other[0].every((r) => ids[u2].includes(r.id)));

    // ---- B. /picks list ----
    const day = easternDateKey(start);
    const filters = { startDateKey: easternDateKey(new Date(start.getTime() - 8 * HOUR)), endDateKey: easternDateKey(new Date(start.getTime() + 8 * HOUR)) };
    const direct = await loadFilteredPicksForUser(u1, filters);
    const lMiss = await getFilteredPicksForUser(u1, filters);
    const lHit = await getFilteredPicksForUser(u1, filters);
    same("B: list miss == direct", lMiss, direct);
    same("A0/B: the switch-off list for the game's day == the direct read", directList, await loadFilteredPicksForUser(u1, { startDateKey: day, endDateKey: day }));
    same("B: list hit == direct (Dates revived)", lHit, direct);
    check("B: list columns are FILTERED_PICK_SELECT's", Object.keys(lHit[0]).sort().join() === Object.keys(FILTERED_PICK_SELECT).sort().join());
    const byStatus = { ...filters, status: "WIN" as const };
    same("B: a status filter is its own entry", await getFilteredPicksForUser(u1, byStatus), await loadFilteredPicksForUser(u1, byStatus));

    // ---- C. aggregates ----
    const sf = { startDateKey: filters.startDateKey, endDateKey: filters.endDateKey };
    same("C: summary miss/hit == direct", [await getPicksSummary(u1, sf), await getPicksSummary(u1, sf)], [await loadPicksSummary(u1, sf), await loadPicksSummary(u1, sf)]);
    const cids = [`${u1}-cB`, `${u1}-cA`];
    same("C: capper records miss/hit == direct", [await getCapperAllTimeRecords(u1, cids), await getCapperAllTimeRecords(u1, [...cids].reverse())], [await loadCapperAllTimeRecords(u1, cids), await loadCapperAllTimeRecords(u1, cids)]);
    same("C: winners / losers miss/hit == direct", [await getDayWinnersAndLosers(u1, day, day), await getDayWinnersAndLosers(u1, day, day)], [await loadDayWinnersAndLosers(u1, day, day), await loadDayWinnersAndLosers(u1, day, day)]);
    same("C: Day consensus miss/hit == direct", [await getDayConsensus(u1, day, day), await getDayConsensus(u1, day, day)], [await loadDayConsensus(u1, day, day), await loadDayConsensus(u1, day, day)]);

    // ---- D. a write busts, the other user is untouched ----
    const u2Before = await getFilteredPicksForUser(u2, filters);
    await prisma.pick.update({ where: { id: `${u1}-p2-lateEdge` }, data: { status: "WIN", gradedAt: new Date() } });
    const stale = await getFilteredPicksForUser(u1, filters);
    check("D: before the bust the cached list still shows the old status (the cache is real)", stale.find((r) => r.id.endsWith("lateEdge"))?.status === "PENDING");
    revalidateUserPickCaches(u1);
    const fresh = await getFilteredPicksForUser(u1, filters);
    check("D: after revalidateUserPickCaches the list shows the write", fresh.find((r) => r.id.endsWith("lateEdge"))?.status === "WIN");
    const board = await getPicksForGames(u1, "NHL", [game]);
    check("D: ...and so does the board window", board[0].find((r) => r.id.endsWith("lateEdge"))?.status === "WIN");
    same("D: user 2's entry is untouched", await getFilteredPicksForUser(u2, filters), u2Before);
  } finally {
    delete process.env.DATA_CACHE_BIG_PICK_READS;
    await cleanup();
    await prisma.$disconnect();
  }
  if (failures > 0) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nAll per-user pick cache parity checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
