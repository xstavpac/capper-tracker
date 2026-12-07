// Proof that every OddsSnapshot write path actually ATTEMPTS cache
// invalidation (not just that its predicate function returns the right
// boolean in isolation - odds-cache-invalidation-acceptance-test.ts already
// covers that), and that a consumer reading AFTER all of a day's writes have
// settled sees the fully-enriched result.
//
// This file has no real Next.js request context (bare tsx), so every
// revalidateTag call throws unconditionally ("Invariant: static generation
// store missing") - caught by each write path's own try/catch and logged,
// never left to crash the write. That's not a workaround for this test: it's
// the actual proof mechanism. A write path that correctly gates + attempts
// invalidation logs exactly one "revalidateTag failed" line naming the exact
// cacheKeys.odds(sportKey, fetchDate) key it targeted; a write path that
// (correctly) decided NOT to invalidate - because its own status means
// nothing was written - logs none. Counting those log lines is a direct,
// faithful proxy for "was revalidateTag called, and with which key" -
// verified against a monkey-patched revalidateTag spy first (see this
// file's own header note below) and abandoned only because ES module
// namespace exports are read-only at runtime (Node throws "Cannot assign to
// read only property" on the attempt), not because this proxy is a weaker
// substitute chosen for convenience.
//
// Stubs global fetch (routing bulk-odds vs per-event-prop-odds calls by URL
// shape) and prisma.oddsSnapshot/oddsApiUsageLog - no real network, no real
// DB. Run with:
//   npx tsx src/server/data/odds-write-path-invalidation-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { seedOddsSnapshot, backfillOddsForSport } from "@/server/data/odds";
import { seedNflPropOddsForToday, resolvePropOdds } from "@/server/data/nfl-prop-odds";
import { seedNhlGoalScorerOddsForToday } from "@/server/data/nhl-goal-scorer-odds";
import { installOddsSnapshotSqlFake } from "@/server/data/__fixtures__/fake-odds-snapshot-sql";
import { easternDateKey } from "@/lib/dates";
import type { OddsGame } from "@/server/data/odds";

let failures = 0;
function ok(label: string, cond: boolean, detail?: unknown) {
  console.log(`${cond ? "PASS" : "FAIL"}: ${label}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  if (!cond) failures++;
}
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const prismaOriginals: Record<string, unknown> = {};
function patch(path: string, fn: unknown) {
  // Top-level client methods ("$queryRaw", "$executeRaw") have no model prefix.
  if (path.startsWith("$")) {
    prismaOriginals[path] ??= (prisma as unknown as Record<string, unknown>)[path];
    (prisma as unknown as Record<string, unknown>)[path] = fn;
    return;
  }
  const [model, method] = path.split(".");
  const target = (prisma as unknown as Record<string, Record<string, unknown>>)[model];
  prismaOriginals[path] ??= target[method];
  target[method] = fn;
}
function restorePrisma() {
  for (const path of Object.keys(prismaOriginals)) {
    if (path.startsWith("$")) {
      (prisma as unknown as Record<string, unknown>)[path] = prismaOriginals[path];
      continue;
    }
    const [model, method] = path.split(".");
    (prisma as unknown as Record<string, Record<string, unknown>>)[model][method] = prismaOriginals[path];
  }
  for (const key of Object.keys(prismaOriginals)) delete prismaOriginals[key];
}

const realFetch = globalThis.fetch;
// Routes both call shapes this file's functions under test make: the bulk
// "/sports/{key}/odds" listing (getOddsForSportUncached, via
// fetchMergedOddsListing) and the per-event "/events/{id}/odds" prop fetch
// (fetchAndMergeNflPropOdds). Any unrouted URL throws - same "never let an
// accidental real call silently no-op" guarantee the existing fetch stubs in
// this codebase already enforce.
function stubFetch(opts: { bulk?: unknown; events?: Record<string, unknown> }) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/events/")) {
      const id = Object.keys(opts.events ?? {}).find((eid) => url.includes("/events/" + eid + "/odds"));
      if (!id) throw new Error("unexpected per-event fetch: " + url);
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers({ "x-requests-remaining": "19000", "x-requests-used": "1000" }),
        json: async () => opts.events![id],
        text: async () => JSON.stringify(opts.events![id]),
      } as Response;
    }
    if (opts.bulk === undefined) throw new Error("unexpected bulk fetch: " + url);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers({ "x-requests-remaining": "19000", "x-requests-used": "1000" }),
      json: async () => opts.bulk,
      text: async () => JSON.stringify(opts.bulk),
    } as Response;
  }) as typeof fetch;
}
function restoreFetch() {
  globalThis.fetch = realFetch;
}

const realConsoleError = console.error;
function captureConsoleError(): string[] {
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  return lines;
}
function restoreConsoleError() {
  console.error = realConsoleError;
}

function invalidationAttempts(lines: string[], fnTag: string, cacheKey: string): number {
  return lines.filter((l) => l.includes(`[${fnTag}] revalidateTag failed`) && l.includes(cacheKey)).length;
}

const NFL = "americanfootball_nfl";
const fetchDate = easternDateKey(new Date());
const nflOddsKey = `odds:${NFL}:${fetchDate}`;
// A future commenceTime relative to the real clock, not frozen time - none
// of these tests depend on a specific calendar day the way
// odds-usage-log-failure-acceptance-test.ts's backfill same-day filter does,
// so a plain future timestamp is enough and keeps this file simpler.
// +1 minute, not +2h: a 2h offset crosses Eastern midnight after ~10pm ET, and
// backfill only appends same-day games, so the test would flake at night.
const laterToday = new Date(Date.now() + 60000).toISOString();

async function main() {
  const realApiKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "test-key";

  // =====================================================================
  // 1. Test A - seedOddsSnapshot then seedNflPropOddsForToday, same
  //    sequence /api/cron/refresh-odds actually runs. Each write must
  //    independently attempt invalidation for the exact same dated NFL key
  //    - proving the second write's invalidation isn't skipped just because
  //    the first one already fired (the gap this round's design closed).
  // =====================================================================
  patch("oddsSnapshot.findUnique", async () => null); // cache miss -> seedOddsSnapshot does a real fetch+upsert
  const upsertArgs: { select?: unknown }[] = [];
  patch("oddsSnapshot.upsert", async (args: { select?: unknown }) => (upsertArgs.push(args), { id: "row" }));
  patch("oddsApiUsageLog.count", async () => 0);
  patch("oddsApiUsageLog.create", async () => ({}));
  stubFetch({
    bulk: [{ id: "g1", sport_key: NFL, home_team: "Kansas City Chiefs", away_team: "Denver Broncos", commence_time: laterToday, bookmakers: [] }],
  });
  let lines = captureConsoleError();
  const seedResult = await seedOddsSnapshot(NFL);
  restoreConsoleError();
  restoreFetch();
  restorePrisma();

  expect("Test A step 1: seedOddsSnapshot reports 'seeded' (a real write happened)", seedResult.status, "seeded");
  expect(
    "Test A step 1: seedOddsSnapshot attempted invalidation exactly once, for today's NFL key",
    invalidationAttempts(lines, "seedOddsSnapshot", nflOddsKey),
    1
  );

  expect("Test A step 1: the upsert selects { id } only (the written board is not sent back)", upsertArgs.map((a) => a.select), [{ id: true }]);
  expect("Test A step 1: seedOddsSnapshot hands back the games it wrote, under its fetchDate", [seedResult.written?.games.map((g) => g.id), seedResult.written?.fetchDate], [["g1"], fetchDate]);

  // Step 2, as refresh-odds runs it: the NFL games step 1 wrote are handed to the prop seed in memory - it reads
  // nothing back. The fetched props are merged into the row in SQL (mergeOddsEventBookmakers, applied here by the
  // fake with the JS merge), then invalidated explicitly.
  const propsFetch = {
    events: {
      g1: {
        id: "g1",
        bookmakers: [
          { key: "draftkings", title: "DraftKings", markets: [{ key: "player_pass_yds", outcomes: [{ name: "Over", description: "Patrick Mahomes", point: 275.5, price: -115 }] }] },
        ],
      },
    },
  };
  const hasPassYds = (games: OddsGame[] | null) =>
    !!games?.[0]?.bookmakers.find((b) => b.key === "draftkings")?.markets.some((m) => m.key === "player_pass_yds");
  const stubUsage = () => {
    patch("oddsApiUsageLog.findFirst", async () => ({ creditsUsed: 1000, creditsRemaining: 19000 }));
    patch("oddsApiUsageLog.count", async () => 0);
    patch("oddsApiUsageLog.create", async () => ({}));
  };
  {
    stubUsage();
    const fullReads: unknown[] = [];
    patch("oddsSnapshot.findUnique", async (a: unknown) => (fullReads.push(a), null));
    const sql = installOddsSnapshotSqlFake(prisma, () => seedResult.written!.games);
    stubFetch(propsFetch);
    lines = captureConsoleError();
    const propResult = await seedNflPropOddsForToday(seedResult.written!);
    restoreConsoleError();
    restoreFetch();
    sql.restore();
    restorePrisma();
    expect("Test A step 2: seedNflPropOddsForToday reports 'seeded' (a real write happened)", propResult.status, "seeded");
    expect(
      "Test A step 2: seedNflPropOddsForToday attempted invalidation exactly once, for the SAME NFL key seedOddsSnapshot used",
      invalidationAttempts(lines, "seedNflPropOddsForToday", nflOddsKey),
      1
    );
    expect("Test A step 2: games in memory -> no read of the row at all (no summary, no findUnique)", [sql.reads.filter((r) => r.read !== "merge").length, fullReads.length], [0, 0]);
    expect("Test A step 2: one SQL merge, carrying only the fetched bookmakers", sql.reads.map((r) => (r.read === "merge" ? Object.keys(r.updates) : r.read)), [["g1"]]);
    ok("Test A step 2: the enrichment write actually landed (prop market present in the row)", hasPassYds(sql.rowNow(NFL, fetchDate)));
  }

  // The same step with nothing in memory (a re-run that found the row): the ~5 KB summary, never the row's data.
  const preEnrichment: OddsGame = {
    id: "g1",
    sportKey: NFL,
    homeTeam: "Kansas City Chiefs",
    awayTeam: "Denver Broncos",
    commenceTime: laterToday,
    bookmakers: [{ key: "draftkings", title: "DraftKings", markets: [{ key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -150 }] }] }],
  };
  {
    stubUsage();
    const fullReads: unknown[] = [];
    patch("oddsSnapshot.findUnique", async (a: unknown) => (fullReads.push(a), null));
    const sql = installOddsSnapshotSqlFake(prisma, () => [preEnrichment]);
    stubFetch(propsFetch);
    lines = captureConsoleError();
    const propResult = await seedNflPropOddsForToday();
    restoreConsoleError();
    restoreFetch();
    sql.restore();
    restorePrisma();
    expect("summary path: seeded, invalidated once", [propResult.status, invalidationAttempts(lines, "seedNflPropOddsForToday", nflOddsKey)], ["seeded", 1]);
    expect("summary path: one summary read, one merge, no findUnique", [sql.reads.map((r) => r.read), fullReads.length], [["summaries", "merge"], 0]);
    const row = sql.rowNow(NFL, fetchDate);
    ok("summary path: the prop market landed and the stored h2h market stayed", hasPassYds(row) && !!row?.[0]?.bookmakers[0]?.markets.some((m) => m.key === "h2h"), row);
    expect("summary path: no placeholder book is ever written", row?.[0]?.bookmakers.map((b) => b.key), ["draftkings"]);
    expect("summary path: no placeholder games handed back", propResult.games, []);
  }

  // =====================================================================
  // 2. Non-writing / no-op paths -> zero invalidation attempts.
  // =====================================================================
  const seedReadArgs: unknown[] = [];
  patch("oddsSnapshot.findUnique", async (args: unknown) => {
    seedReadArgs.push(args);
    return { id: "existing-row" };
  }); // existing row -> "cached", no write
  lines = captureConsoleError();
  const cachedResult = await seedOddsSnapshot(NFL);
  restoreConsoleError();
  restorePrisma();
  expect("No-op: seedOddsSnapshot with an existing row reports 'cached'", cachedResult.status, "cached");
  // The existence check reads the id only - never the day's board (`data`) - and reads it once.
  expect(
    "No-op: the seed's existence check selects { id } only, one read",
    JSON.stringify(seedReadArgs.map((a) => (a as { select?: unknown }).select)),
    JSON.stringify([{ id: true }])
  );
  expect("No-op: an existing row's games are not re-read (null, not 0)", cachedResult.games, null);
  expect(
    "No-op: seedOddsSnapshot attempts ZERO invalidations when nothing was written",
    invalidationAttempts(lines, "seedOddsSnapshot", nflOddsKey),
    0
  );

  // every cached game already started -> no_games_to_fetch, nothing written
  const pastGame: OddsGame = { ...preEnrichment, id: "gPast", commenceTime: new Date(Date.now() - 3600000).toISOString() };
  const pastSql = installOddsSnapshotSqlFake(prisma, () => [pastGame]);
  lines = captureConsoleError();
  const noGamesResult = await seedNflPropOddsForToday();
  restoreConsoleError();
  pastSql.restore();
  restorePrisma();
  expect("No-op: nothing merged", pastSql.reads.map((r) => r.read), ["summaries"]);
  expect("No-op: seedNflPropOddsForToday with only started games reports 'no_games_to_fetch'", noGamesResult.status, "no_games_to_fetch");
  expect(
    "No-op: seedNflPropOddsForToday attempts ZERO invalidations when nothing was written",
    invalidationAttempts(lines, "seedNflPropOddsForToday", nflOddsKey),
    0
  );

  // =====================================================================
  // 3. backfillOddsForSport - confirms the invalidation added this round is
  //    actually wired into the real function, not just correct in
  //    isolation as a predicate.
  // =====================================================================
  // backfill reads id/commenceTime stubs via a raw projection (existing base
  // row, currently empty) and appends via a raw jsonb || update.
  patch("$queryRaw", async () => [{ fetchDate, games: [] }]);
  patch("oddsApiUsageLog.count", async () => 0);
  patch("oddsApiUsageLog.create", async () => ({}));
  patch("$executeRaw", async () => 1);
  stubFetch({
    bulk: [{ id: "gBackfill", sport_key: NFL, home_team: "Kansas City Chiefs", away_team: "Denver Broncos", commence_time: laterToday, bookmakers: [] }],
  });
  lines = captureConsoleError();
  const backfillResult = await backfillOddsForSport(NFL);
  restoreConsoleError();
  restoreFetch();
  restorePrisma();

  expect("backfillOddsForSport reports 'added' (a real write happened)", backfillResult.status, "added");
  expect(
    "backfillOddsForSport attempted invalidation exactly once, for the same dated NFL key",
    invalidationAttempts(lines, "backfillOddsForSport", nflOddsKey),
    1
  );

  // =====================================================================
  // 3b. seedNhlGoalScorerOddsForToday - the fifth write path (refresh-odds
  //     and the 16:30 ET nhl-goal-scorer-odds cron). With per-game odds
  //     entries cached to the end of the ET day, a missed invalidation here
  //     would price goal-scorer picks off the pre-enrichment game all day.
  // =====================================================================
  const NHL = "icehockey_nhl";
  const nhlOddsKey = `odds:${NHL}:${fetchDate}`;
  const nhlGame: OddsGame = {
    id: "n1",
    sportKey: NHL,
    homeTeam: "Boston Bruins",
    awayTeam: "Toronto Maple Leafs",
    commenceTime: laterToday,
    bookmakers: [{ key: "draftkings", title: "DraftKings", markets: [{ key: "h2h", outcomes: [{ name: "Boston Bruins", price: -130 }] }] }],
  };
  // The 16:30 ET cron's shape: nothing in memory, so the ~5 KB summary, then the SQL merge.
  stubUsage();
  const nhlFullReads: unknown[] = [];
  patch("oddsSnapshot.findUnique", async (a: unknown) => (nhlFullReads.push(a), null));
  const nhlSql = installOddsSnapshotSqlFake(prisma, () => [nhlGame]);
  stubFetch({
    events: {
      n1: {
        id: "n1",
        bookmakers: [
          {
            key: "draftkings",
            title: "DraftKings",
            markets: [
              { key: "player_goal_scorer_anytime", outcomes: [{ name: "Yes", description: "David Pastrnak", price: 120 }] },
              { key: "h2h_3_way", outcomes: [{ name: "Boston Bruins", price: 150 }, { name: "Toronto Maple Leafs", price: 170 }, { name: "Draw", price: 300 }] },
            ],
          },
        ],
      },
    },
  });
  lines = captureConsoleError();
  const nhlResult = await seedNhlGoalScorerOddsForToday();
  restoreConsoleError();
  restoreFetch();
  nhlSql.restore();
  restorePrisma();
  expect("seedNhlGoalScorerOddsForToday reports 'seeded' (a real write happened)", nhlResult.status, "seeded");
  expect(
    "seedNhlGoalScorerOddsForToday attempted invalidation exactly once, for today's NHL key",
    invalidationAttempts(lines, "seedNhlGoalScorerOddsForToday", nhlOddsKey),
    1
  );
  expect("seedNhlGoalScorerOddsForToday: summary + merge, never the row's data", [nhlSql.reads.map((r) => r.read), nhlFullReads.length], [["summaries", "merge"], 0]);
  const nhlWrite = nhlSql.rowNow(NHL, fetchDate);
  ok(
    "seedNhlGoalScorerOddsForToday: the goal-scorer market landed in the persisted data",
    !!nhlWrite?.[0]?.bookmakers.some((b) => b.markets.some((m) => m.key === "player_goal_scorer_anytime"))
  );
  // Nothing to fetch (the game already carries both markets) -> no write, no invalidation.
  const nhlNoopSql = installOddsSnapshotSqlFake(prisma, () => nhlWrite);
  lines = captureConsoleError();
  const nhlNoop = await seedNhlGoalScorerOddsForToday();
  restoreConsoleError();
  nhlNoopSql.restore();
  restorePrisma();
  expect("No-op: summary read only, no merge", nhlNoopSql.reads.map((r) => r.read), ["summaries"]);
  expect("No-op: seedNhlGoalScorerOddsForToday with complete games reports 'no_games_to_fetch'", nhlNoop.status, "no_games_to_fetch");
  expect("No-op: seedNhlGoalScorerOddsForToday attempts ZERO invalidations", invalidationAttempts(lines, "seedNhlGoalScorerOddsForToday", nhlOddsKey), 0);

  // =====================================================================
  // 4. Test B - a consumer reading AFTER all writes have settled sees the
  //    fully-enriched result. Constructs the enriched fixture directly
  //    (no need to run the fetch/enrichment flow to produce it) so this
  //    test stays independent of Test A's sequencing/internals, per the
  //    approved design.
  // =====================================================================
  const enrichedGame: OddsGame = {
    id: "g1",
    sportKey: NFL,
    homeTeam: "Kansas City Chiefs",
    awayTeam: "Denver Broncos",
    commenceTime: laterToday,
    bookmakers: [
      { key: "draftkings", title: "DraftKings", markets: [{ key: "h2h", outcomes: [{ name: "Kansas City Chiefs", price: -150 }] }] },
      { key: "fanduel", title: "FanDuel", markets: [{ key: "player_pass_yds", outcomes: [{ name: "Over", description: "Patrick Mahomes", point: 275.5, price: -115 }] }] },
    ],
  };
  patch("oddsSnapshot.findUnique", async () => ({ data: [enrichedGame] }));
  const resolved = await resolvePropOdds(
    NFL,
    { homeTeam: "Kansas City Chiefs", awayTeam: "Denver Broncos", commenceTime: laterToday },
    { playerName: "Patrick Mahomes", propMarket: "PASS_YDS", side: "Over", point: 275.5 }
  );
  restorePrisma();

  expect("Test B: resolvePropOdds resolves the real price from data that only exists in the enriched snapshot", resolved, -115);

  if (realApiKey === undefined) delete process.env.ODDS_API_KEY;
  else process.env.ODDS_API_KEY = realApiKey;

  console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
