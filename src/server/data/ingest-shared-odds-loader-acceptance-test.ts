// The catalog import (runCatalogImportForUser) now hands ONE request-wide odds loader to every step that reads the
// odds board. This pins, offline, the three steps that used to call getOddsForSport directly - recovery's live-team
// gather, the wide schedule check and the league activity check - run the way one ingest request runs them:
//
//   1. their output is identical whether each read goes straight to the source (the old behavior: every call its
//      own read) or through one shared createRequestOddsLoader;
//   2. shared, each sport's odds are read exactly once across all three steps; unshared, more than once;
//   3. every odds read goes through the loader they are given - none falls back to getOddsForSport's own
//      OddsSnapshot read (a stand-in Prisma client counts those, and must see zero).
//
// The duplicate / missing-total checks and the import's pricing already took a loader per call; the DB-backed
// ingest-shared-odds-loader-statements test covers the whole import end to end.
//
// No DB, no network: the app's Prisma client is a stand-in installed before any app module loads, and the score
// feeds are served by mockFetch (an empty slate, so the odds board is what decides).
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/ingest-shared-odds-loader-acceptance-test.ts
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";
import type { OddsGame, OddsLoader } from "@/server/data/odds";

let snapshotReads = 0;
// Any model, any method: an empty result. oddsSnapshot reads are counted - getOddsForSport's own read.
const stubPrisma: unknown = new Proxy(
  {},
  {
    get(_t, model: string) {
      if (model === "$queryRaw" || model === "$queryRawUnsafe") return async () => [];
      if (model === "$executeRaw" || model === "$executeRawUnsafe") return async () => 0;
      if (typeof model !== "string" || model.startsWith("$") || model === "then") return undefined;
      return new Proxy(
        {},
        {
          get(_m, method: string) {
            return async () => {
              if (model === "oddsSnapshot") snapshotReads++;
              return method.startsWith("findMany") || method === "groupBy" ? [] : method === "count" ? 0 : null;
            };
          },
        }
      );
    },
  }
);
(globalThis as unknown as { prisma: unknown }).prisma = stubPrisma;

const net = mockFetch((url) => {
  // Empty score feeds: ESPN scoreboards, MLB schedule, NHL schedule. Anything else: a 404 the feeds tolerate.
  if (url.hostname.endsWith("espn.com")) return { events: [] };
  if (url.hostname === "statsapi.mlb.com") return { dates: [] };
  if (url.hostname.endsWith("nhle.com")) return { gameWeek: [], games: [] };
  return new Response("not found", { status: 404 });
});

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

const NOW = Date.now();
const inHours = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const game = (id: string, home: string, away: string, at: string): OddsGame =>
  ({ id, sport_key: "x", commenceTime: at, homeTeam: home, awayTeam: away, bookmakers: [] }) as unknown as OddsGame;

// What the odds board holds per sport: NBA and NCAAB have games in the next days; NHL's board is empty.
const BOARD: Record<string, OddsGame[]> = {
  basketball_nba: [game("nba1", "Los Angeles Lakers", "Boston Celtics", inHours(30)), game("nba2", "Denver Nuggets", "Utah Jazz", inHours(54))],
  basketball_ncaab: [game("cbb1", "Duke Blue Devils", "Kansas Jayhawks", inHours(28))],
  icehockey_nhl: [],
};

async function main() {
  const { gatherLiveTeamNames } = await import("@/server/data/recover-unresolved-core");
  const { runTeamWideScheduleCheck, runLeagueActivityCheck } = await import("@/server/data/catalog-disambiguation-checks");
  const { createRequestOddsLoader } = await import("@/server/data/odds");

  // One ingest request's three odds-board steps, in the order runCatalogImportForUser runs them.
  async function ingestSteps(getOdds: OddsLoader) {
    const recovery = await gatherLiveTeamNames(getOdds);
    const wide = await runTeamWideScheduleCheck(
      [
        { nickname: "Lakers", sport: "NBA" },
        { nickname: "Celtics", sport: "NBA" },
        { nickname: "Blue Devils", sport: "NCAAB" },
        { nickname: "Bruins", sport: "NHL" },
      ] as never,
      getOdds
    );
    const activity = await runLeagueActivityCheck(["NBA", "NCAAB", "NHL"], new Date(NOW).toISOString(), getOdds);
    const teams = recovery.teams.map((t) => `${t.sport}|${t.name}|${t.opponent}|${t.commenceTime}`).sort();
    return { teams, completeSports: [...recovery.completeSports].sort(), wide, activity };
  }

  function source() {
    const reads: Record<string, number> = {};
    const load: OddsLoader = async (sportKey) => {
      reads[sportKey] = (reads[sportKey] ?? 0) + 1;
      return BOARD[sportKey] ?? [];
    };
    return { load, reads };
  }

  // Before: every call reads the source itself (what separate getOddsForSport calls did on a cache miss).
  const before = source();
  const unshared = await ingestSteps((k, d) => before.load(k, d));
  // After: one createRequestOddsLoader for the whole request.
  const after = source();
  const shared = await ingestSteps(createRequestOddsLoader(after.load));

  check("identical output: live teams for recovery", shared.teams, unshared.teams);
  check("identical output: complete sports for recovery", shared.completeSports, unshared.completeSports);
  check("identical output: wide schedule check", shared.wide, unshared.wide);
  check("identical output: league activity check", shared.activity, unshared.activity);

  // The checks really used the board (so "identical" isn't two empty results).
  check("recovery saw the NBA and NCAAB board teams", shared.teams.filter((t) => /Lakers|Celtics|Nuggets|Jazz|Duke|Kansas/.test(t)).length, 6);
  check("wide schedule check found the boarded teams", [shared.wide["Lakers|NBA"], shared.wide["Blue Devils|NCAAB"], shared.wide["Bruins|NHL"]], [true, true, false]);
  check("league activity from the board", [shared.activity.NBA, shared.activity.NCAAB, shared.activity.NHL], [true, true, false]);

  const sportsRead = Object.keys(after.reads).sort();
  check("shared: every sport read exactly once across the three steps", sportsRead.map((k) => after.reads[k]), sportsRead.map(() => 1));
  check("unshared: the same request read NBA more than once", (before.reads.basketball_nba ?? 0) > 1, true);
  check("unshared: NCAAB more than once too", (before.reads.basketball_ncaab ?? 0) > 1, true);

  check("no odds read bypassed the loader (zero direct OddsSnapshot reads)", snapshotReads, 0);
  check("no unexpected network requests", net.unexpected, []);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
