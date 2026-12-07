// Proof for the fetch/merge/orchestration half of nfl-prop-odds.ts
// (mergePropBookmakersIntoGame, fetchAndMergeNflPropOdds,
// seedNflPropOddsForToday) - the normalization half
// (normalizePlayerPropLines) has its own test file,
// nfl-prop-odds-acceptance-test.ts.
//
// Pure except that prisma.oddsSnapshot / prisma.oddsApiUsageLog and global
// fetch are stubbed throughout - no real network call, no real DB. NEVER
// remove the "unexpected fetch" throw in stubFetch below: this file exists
// specifically to prove the credit-gate stops calls before they happen, so
// an accidental real call here would spend real money silently.
//
// Listed in PURE_DESPITE_PRISMA_IMPORT in scripts/run-tests.mjs. Run with:
//   npx tsx src/server/data/nfl-prop-odds-fetch-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { mergePropBookmakersIntoGame, fetchAndMergeNflPropOdds, seedNflPropOddsForToday } from "@/server/data/nfl-prop-odds";
import type { OddsGame } from "@/server/data/odds";
import { installOddsSnapshotSqlFake } from "@/server/data/__fixtures__/fake-odds-snapshot-sql";
import { easternDateKey } from "@/lib/dates";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}
function ok(label: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? "PASS" : "FAIL"}: ${label}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!cond) failures++;
}

const prismaOriginals: Record<string, unknown> = {};
function patch(path: string, fn: unknown) {
  const [model, method] = path.split(".");
  const target = (prisma as unknown as Record<string, Record<string, unknown>>)[model];
  prismaOriginals[path] ??= target[method];
  target[method] = fn;
}
function restorePrisma() {
  for (const path of Object.keys(prismaOriginals)) {
    const [model, method] = path.split(".");
    (prisma as unknown as Record<string, Record<string, unknown>>)[model][method] = prismaOriginals[path];
  }
}

const realFetch = globalThis.fetch;
let fetchCalls: string[] = [];
// routes: eventId -> response. Any URL not matching a routed eventId throws,
// same "never let this silently no-op into a real call" guarantee as
// odds-preseason-merge-acceptance-test.ts's stubFetchByKey.
function stubEventOddsFetch(routes: Record<string, { ok: boolean; status?: number; body?: unknown; headers?: Record<string, string> }>) {
  fetchCalls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchCalls.push(url.replace(/apiKey=[^&]+/, "apiKey=REDACTED"));
    const match = Object.keys(routes).find((id) => url.includes("/events/" + id + "/odds"));
    if (!match) throw new Error("unexpected fetch (would have spent real credits): " + url.replace(/apiKey=[^&]+/, "apiKey=REDACTED"));
    const r = routes[match];
    return {
      ok: r.ok,
      status: r.status ?? (r.ok ? 200 : 500),
      statusText: r.ok ? "OK" : "ERR",
      headers: new Headers(r.headers ?? {}),
      json: async () => r.body ?? {},
      text: async () => JSON.stringify(r.body ?? {}),
    } as Response;
  }) as typeof fetch;
}
function restoreFetch() {
  globalThis.fetch = realFetch;
}

function baseGame(id: string, commenceTime: string): OddsGame {
  return {
    id,
    sportKey: "americanfootball_nfl",
    homeTeam: "Kansas City Chiefs",
    awayTeam: "Denver Broncos",
    commenceTime,
    bookmakers: [
      { key: "draftkings", title: "DraftKings", markets: [{ key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -150 }] }] },
    ],
  };
}

async function main() {
  // =====================================================================
  // 1. mergePropBookmakersIntoGame - pure, no stubbing
  // =====================================================================
  const g1 = baseGame("evt1", "2026-09-21T17:00:00Z");
  const merged1 = mergePropBookmakersIntoGame(g1, [
    { key: "draftkings", title: "DraftKings", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "Patrick Mahomes", price: 700 }] }] },
    { key: "fanduel", title: "FanDuel", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "Travis Kelce", price: 200 }] }] },
  ]);
  expect("merge: existing bookmaker (draftkings) keeps its h2h market AND gains the prop market", merged1.bookmakers.find((b) => b.key === "draftkings")?.markets.map((m) => m.key), ["h2h", "player_anytime_td"]);
  ok("merge: a book absent from the original game (fanduel) is added as a new bookmaker", !!merged1.bookmakers.find((b) => b.key === "fanduel"));
  expect("merge: original game object is not mutated (new bookmakers array)", g1.bookmakers.length, 1);

  const merged2 = mergePropBookmakersIntoGame(merged1, [
    { key: "draftkings", title: "DraftKings", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "UPDATED", price: 999 }] }] },
  ]);
  const dkMarket = merged2.bookmakers.find((b) => b.key === "draftkings")?.markets.find((m) => m.key === "player_anytime_td");
  expect("merge: re-merging the SAME market key replaces rather than duplicates", dkMarket?.outcomes, [{ name: "Yes", description: "UPDATED", price: 999 }]);

  // =====================================================================
  // 2. fetchAndMergeNflPropOdds - credit gate + per-event fetch/merge
  // =====================================================================
  // 2a. Usage already at/over 95% -> every event skipped, ZERO fetch calls.
  patch("oddsApiUsageLog.findFirst", async () => ({ creditsUsed: 19500, creditsRemaining: 500 })); // 97.5%
  stubEventOddsFetch({}); // no routes - ANY call throws
  const gated = await fetchAndMergeNflPropOdds([baseGame("evtA", "2026-09-21T17:00:00Z")], "test-key");
  expect("credit gate: usage >=95% skips the event entirely", { fetched: gated.eventsFetched, skipped: gated.eventsSkippedCreditGate }, { fetched: 0, skipped: 1 });
  expect("credit gate: zero fetch calls made when gated", fetchCalls.length, 0);
  restoreFetch();

  // 2b. Healthy usage -> fetches, merges, and persists usage.
  patch("oddsApiUsageLog.findFirst", async () => ({ creditsUsed: 1000, creditsRemaining: 19000 })); // 5%
  let usageWrites: any[] = [];
  patch("oddsApiUsageLog.count", async () => 0);
  patch("oddsApiUsageLog.create", async ({ data }: { data: any }) => {
    usageWrites.push(data);
    return { id: "row", ...data };
  });
  stubEventOddsFetch({
    evtB: {
      ok: true,
      headers: { "x-requests-remaining": "18995", "x-requests-used": "1005" },
      body: {
        id: "evtB",
        bookmakers: [{ key: "draftkings", title: "DraftKings", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "Patrick Mahomes", price: 700 }] }] }],
      },
    },
  });
  const healthy = await fetchAndMergeNflPropOdds([baseGame("evtB", "2026-09-21T17:00:00Z")], "test-key");
  expect("healthy: one event fetched and merged", { fetched: healthy.eventsFetched, skipped: healthy.eventsSkippedCreditGate, failed: healthy.eventsFailed }, { fetched: 1, skipped: 0, failed: 0 });
  expect("healthy: the merged game now has the player_anytime_td market", healthy.games[0].bookmakers.find((b) => b.key === "draftkings")?.markets.map((m) => m.key), ["h2h", "player_anytime_td"]);
  expect("healthy: usage was persisted for this call", usageWrites.length, 1);
  expect("healthy: exactly one fetch call, bundling all 8 markets (not 8 separate calls)", fetchCalls.length, 1);
  ok(
    "healthy: that one call's markets param lists all 8 ingested markets",
    fetchCalls[0].includes(
      "markets=player_pass_tds,player_pass_yds,player_pass_attempts,player_pass_completions,player_anytime_td,player_rush_yds,player_reception_yds,player_receptions"
    ),
    fetchCalls[0]
  );
  restoreFetch();

  // 2c. A mid-batch threshold crossing stops the REST of the batch.
  patch("oddsApiUsageLog.findFirst", async () => ({ creditsUsed: 1000, creditsRemaining: 19000 })); // starts healthy (5%)
  usageWrites = [];
  patch("oddsApiUsageLog.create", async ({ data }: { data: any }) => {
    usageWrites.push(data);
    return { id: "row", ...data };
  });
  stubEventOddsFetch({
    evtC: {
      ok: true,
      headers: { "x-requests-remaining": "500", "x-requests-used": "19500" }, // 97.5% - crosses the line on THIS call
      body: { id: "evtC", bookmakers: [{ key: "draftkings", title: "DraftKings", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "P1", price: 100 }] }] }] },
    },
    // evtD deliberately has no route - if the loop wrongly tries to fetch it
    // after evtC pushed usage over 95%, this test throws.
  });
  const midBatch = await fetchAndMergeNflPropOdds(
    [baseGame("evtC", "2026-09-21T17:00:00Z"), baseGame("evtD", "2026-09-21T18:00:00Z")],
    "test-key"
  );
  expect("mid-batch: first event fetched (usage was healthy at the time)", midBatch.eventsFetched, 1);
  expect("mid-batch: second event skipped (this call's own response pushed usage over 95%)", midBatch.eventsSkippedCreditGate, 1);
  expect("mid-batch: exactly one fetch call made - the loop stopped, not just logged a warning", fetchCalls.length, 1);
  restoreFetch();
  restorePrisma();

  // =====================================================================
  // 3. seedNflPropOddsForToday - status paths
  // =====================================================================
  const realApiKey = process.env.ODDS_API_KEY;

  // 3a. No API key configured -> no_api_key, no DB read, no fetch.
  delete process.env.ODDS_API_KEY;
  stubEventOddsFetch({});
  // Today's row is read only through the SQL statements (summary / merge, answered by the shared fake); a full-row
  // findUnique must never happen again.
  patch("oddsSnapshot.findUnique", async () => {
    throw new Error("the prop seed must never read the full row");
  });
  let sql = installOddsSnapshotSqlFake(prisma, () => {
    throw new Error("should not read the snapshot when there's no API key");
  });
  const noKey = await seedNflPropOddsForToday();
  expect("seedNflPropOddsForToday: no ODDS_API_KEY -> no_api_key, no games touched", { status: noKey.status, fetched: noKey.eventsFetched, reads: sql.reads.length }, { status: "no_api_key", fetched: 0, reads: 0 });
  sql.restore();
  restorePrisma();
  restoreFetch();

  // 3b-3d all need a key configured to get past that same no_api_key check -
  // a fixed test value, not `realApiKey`, which is undefined in CI (no
  // ODDS_API_KEY secret there) and would otherwise leave the key deleted for
  // the rest of this section, same as it did before this fix (every one of
  // 3b/3c/3d silently degenerated to the 3a no_api_key case in CI, invisible
  // locally wherever a real key happens to be in .env). Never used for a
  // real call - stubEventOddsFetch throws on any unrouted URL regardless.
  process.env.ODDS_API_KEY = "test-key";

  // 3b. No snapshot row for today yet (bulk seed hasn't run / failed) -> no_snapshot.
  patch("oddsSnapshot.findUnique", async () => {
    throw new Error("the prop seed must never read the full row");
  });
  sql = installOddsSnapshotSqlFake(prisma, () => null);
  stubEventOddsFetch({});
  const noSnap = await seedNflPropOddsForToday();
  expect("seedNflPropOddsForToday: no snapshot row today -> no_snapshot", noSnap.status, "no_snapshot");
  sql.restore();
  restorePrisma();
  restoreFetch();

  // 3c. Snapshot exists but every game already started -> no_games_to_fetch.
  const pastGame = baseGame("pastEvt", "2020-01-01T00:00:00Z");
  sql = installOddsSnapshotSqlFake(prisma, () => [pastGame]);
  stubEventOddsFetch({});
  const allStarted = await seedNflPropOddsForToday();
  expect("seedNflPropOddsForToday: all games already started -> no_games_to_fetch", allStarted.status, "no_games_to_fetch");
  expect("seedNflPropOddsForToday: no_games_to_fetch reads only the summary, merges nothing", sql.reads.map((r) => r.read), ["summaries"]);
  sql.restore();
  restoreFetch();

  // 3d. Happy path: one not-started game gets props merged in SQL; an
  //     already-started game in the same snapshot is left untouched.
  const future = baseGame("futureEvt", "2099-01-01T00:00:00Z");
  const started = baseGame("startedEvt", "2020-01-01T00:00:00Z");
  const fetchDate = easternDateKey(new Date());
  patch("oddsApiUsageLog.findFirst", async () => ({ creditsUsed: 1000, creditsRemaining: 19000 }));
  patch("oddsApiUsageLog.count", async () => 0);
  patch("oddsApiUsageLog.create", async ({ data }: { data: any }) => ({ id: "row", ...data }));
  const tdRoute = {
    futureEvt: {
      ok: true,
      headers: { "x-requests-remaining": "18999", "x-requests-used": "1001" },
      body: { id: "futureEvt", bookmakers: [{ key: "draftkings", title: "DraftKings", markets: [{ key: "player_anytime_td", outcomes: [{ name: "Yes", description: "Patrick Mahomes", price: 700 }] }] }] },
    },
  };
  for (const source of ["summary", "memory"] as const) {
    sql = installOddsSnapshotSqlFake(prisma, () => [future, started]);
    stubEventOddsFetch(tdRoute);
    const happy = await seedNflPropOddsForToday(source === "memory" ? { games: [future, started], fetchDate } : undefined);
    expect(`[${source}] seedNflPropOddsForToday: happy path status`, happy.status, "seeded");
    expect(`[${source}] seedNflPropOddsForToday: only the not-started event was fetched`, happy.eventsFetched, 1);
    expect(
      `[${source}] reads: ${source === "memory" ? "none" : "one summary"}, then one merge carrying only the fetched event`,
      sql.reads.map((r) => (r.read === "merge" ? Object.keys(r.updates) : r.read)),
      source === "memory" ? [["futureEvt"]] : ["summaries", ["futureEvt"]]
    );
    const persisted = sql.rowNow("americanfootball_nfl", fetchDate);
    ok(`[${source}] the row still has both games`, persisted !== null && persisted.length === 2, persisted);
    const persistedFuture = persisted?.find((g) => g.id === "futureEvt");
    const persistedStarted = persisted?.find((g) => g.id === "startedEvt");
    ok(`[${source}] the future game gained the prop market`, !!persistedFuture?.bookmakers.find((b) => b.markets.some((m) => m.key === "player_anytime_td")));
    ok(`[${source}] the future game kept its stored markets`, JSON.stringify(persistedFuture?.bookmakers.flatMap((b) => b.markets.map((m) => m.key))).includes('"h2h"'), persistedFuture);
    expect(`[${source}] the already-started game is byte-for-byte untouched`, persistedStarted, started);
    expect(`[${source}] returned games: the merged day in memory, nothing for summary placeholders`, happy.games.length, source === "memory" ? 2 : 0);
    sql.restore();
    restoreFetch();
  }

  // 3e. The only call fails -> nothing_fetched, nothing written.
  sql = installOddsSnapshotSqlFake(prisma, () => [future]);
  stubEventOddsFetch({ futureEvt: { ok: false, status: 500 } });
  const failed = await seedNflPropOddsForToday();
  expect("seedNflPropOddsForToday: every call failed -> nothing_fetched, no merge", [failed.status, sql.reads.map((r) => r.read)], ["nothing_fetched", ["summaries"]]);
  sql.restore();
  restorePrisma();
  restoreFetch();
  if (realApiKey === undefined) delete process.env.ODDS_API_KEY;
  else process.env.ODDS_API_KEY = realApiKey;

  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
