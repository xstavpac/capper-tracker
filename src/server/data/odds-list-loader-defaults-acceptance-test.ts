// The readers that only ask which games a league has (each game's id, teams and start time) default to
// getOddsListForSport, the ticker's slim cached projection, never to getOddsForSport's whole-board read:
//
//   1. called with no loader (how /picks/import's recovery and disambiguation server actions, and the review row's
//      game lists, call them), they make ZERO prisma.oddsSnapshot reads - readSnapshotData's findUnique, the
//      DB Monitor's "Odds snapshot full row", is the read this removes - and only the ticker projection's raw SQL;
//   2. their output is identical to the same call handed a full-board loader (every book and market present), so
//      nothing they decide ever depended on a price;
//   3. getOddsListForSport's games are stubs: the stored games' id / teams / start, the sport key, bookmakers [].
//
// No DB, no network: the app's Prisma client is a stand-in installed before any app module loads, and the score
// feeds are served by mockFetch (an empty slate, so the odds board is what decides).
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/odds-list-loader-defaults-acceptance-test.ts
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";
import type { OddsGame, OddsLoader } from "@/server/data/odds";

const NOW = Date.now();
const inHours = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const BOOKS = [
  { key: "fanduel", title: "FanDuel", markets: [{ key: "h2h", outcomes: [{ name: "A", price: -110 }, { name: "B", price: -110 }] }] },
];
const game = (id: string, sportKey: string, home: string, away: string, at: string): OddsGame =>
  ({ id, sportKey, commenceTime: at, homeTeam: home, awayTeam: away, bookmakers: BOOKS }) as unknown as OddsGame;

// Today's stored board per sport: NBA and NCAAB have games in the next days; every other league's row is empty.
const BOARD: Record<string, OddsGame[]> = {
  basketball_nba: [
    game("nba1", "basketball_nba", "Los Angeles Lakers", "Boston Celtics", inHours(30)),
    game("nba2", "basketball_nba", "Denver Nuggets", "Utah Jazz", inHours(54)),
  ],
  basketball_ncaab: [game("cbb1", "basketball_ncaab", "Duke Blue Devils", "Kansas Jayhawks", inHours(28))],
};

let snapshotModelReads = 0;
const tickerReads: string[] = [];
const otherOddsRaw: string[] = [];
type SqlLike = { sql?: string; strings?: string[]; values?: unknown[] };
const sqlText = (q: unknown) => {
  const s = q as SqlLike;
  return s?.sql ?? s?.strings?.join("?") ?? String(q);
};
const stubPrisma: unknown = new Proxy(
  {},
  {
    get(_t, model: string) {
      if (model === "$queryRaw" || model === "$queryRawUnsafe")
        return async (q: unknown) => {
          const text = sqlText(q);
          if (/\bodds_snapshots\b/.test(text) && /'homeTeam', g\.elem->>'homeTeam'/.test(text)) {
            const sportKey = String((q as SqlLike).values?.[0]);
            tickerReads.push(sportKey);
            const games = (BOARD[sportKey] ?? []).map((g) => ({ id: g.id, homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime }));
            return [{ games }];
          }
          if (/\bodds_snapshots\b/.test(text)) otherOddsRaw.push(text.slice(0, 80));
          return [];
        };
      if (model === "$executeRaw" || model === "$executeRawUnsafe") return async () => 0;
      if (typeof model !== "string" || model.startsWith("$") || model === "then") return undefined;
      return new Proxy(
        {},
        {
          get(_m, method: string) {
            return async () => {
              if (model === "oddsSnapshot") snapshotModelReads++;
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

async function main() {
  const { gatherLiveTeamNames, recoverUnresolvedPicks } = await import("@/server/data/recover-unresolved-core");
  const { runTeamWideScheduleCheck, runLeagueActivityCheck } = await import("@/server/data/catalog-disambiguation-checks");
  const { getOddsListForSport, listTeamCandidateGames, searchLeagueGames, leagueDaySlateStored } = await import("@/server/data/odds");
  const { easternDateKey } = await import("@/lib/dates");

  const full: OddsLoader = async (sportKey) => BOARD[sportKey] ?? [];
  const today = easternDateKey(new Date(NOW));
  const tomorrow = easternDateKey(new Date(NOW + 30 * 3600_000));
  const wideQueries = [
    { nickname: "Lakers", sport: "NBA" },
    { nickname: "Blue Devils", sport: "NCAAB" },
    { nickname: "Bruins", sport: "NHL" },
  ] as never;

  // Each reader once with the full board handed in, once with its default.
  const teamsOf = (r: Awaited<ReturnType<typeof gatherLiveTeamNames>>) =>
    r.teams.map((t) => `${t.sport}|${t.name}|${t.opponent}|${t.commenceTime}`).sort();
  const viaFull = {
    recovery: teamsOf(await gatherLiveTeamNames(full)),
    wide: await runTeamWideScheduleCheck(wideQueries, full),
    activity: await runLeagueActivityCheck(["NBA", "NCAAB", "NHL"], new Date(NOW).toISOString(), full),
    candidates: await listTeamCandidateGames("basketball_nba", "Lakers", today, new Date(NOW + 8 * 24 * 3600_000), { getOdds: full }),
  };
  const before = snapshotModelReads;
  const viaDefault = {
    recovery: teamsOf(await gatherLiveTeamNames()),
    wide: await runTeamWideScheduleCheck(wideQueries),
    activity: await runLeagueActivityCheck(["NBA", "NCAAB", "NHL"], new Date(NOW).toISOString()),
    candidates: await listTeamCandidateGames("basketball_nba", "Lakers", today, new Date(NOW + 8 * 24 * 3600_000)),
  };
  const search = await searchLeagueGames("basketball_ncaab", "duke", today, tomorrow);
  const slate = await leagueDaySlateStored("basketball_nba", easternDateKey(new Date(inHours(30))));
  await recoverUnresolvedPicks("some line nobody can parse 123", []);

  check("identical output: recovery's live teams", viaDefault.recovery, viaFull.recovery);
  check("identical output: wide schedule check", viaDefault.wide, viaFull.wide);
  check("identical output: league activity check", viaDefault.activity, viaFull.activity);
  check("identical output: review candidate games", viaDefault.candidates, viaFull.candidates);
  // The board really decided (so "identical" isn't two empty results).
  check("recovery saw the boarded NBA and NCAAB teams", viaDefault.recovery.filter((t) => /Lakers|Celtics|Nuggets|Jazz|Duke|Kansas/.test(t)).length, 6);
  check("wide schedule check found the boarded teams", [viaDefault.wide["Lakers|NBA"], viaDefault.wide["Blue Devils|NCAAB"], viaDefault.wide["Bruins|NHL"]], [true, true, false]);
  check("league activity from the board", [viaDefault.activity.NBA, viaDefault.activity.NCAAB, viaDefault.activity.NHL], [true, true, false]);
  check("review candidates list the Lakers game", viaDefault.candidates.map((g) => g.id), ["nba1"]);
  check("searchLeagueGames finds Duke from the slim list", search.map((g) => g.id), ["cbb1"]);
  check("leagueDaySlateStored sees the slim list's game day", slate, true);

  check("defaults made zero prisma.oddsSnapshot reads (no whole-board read)", snapshotModelReads - before, 0);
  check("defaults read the ticker projection", tickerReads.includes("basketball_nba") && tickerReads.includes("basketball_ncaab"), true);
  check("no other odds_snapshots SQL", otherOddsRaw, []);

  const stubs = await getOddsListForSport("basketball_nba");
  check(
    "getOddsListForSport: stubs with id / teams / start, the sport key, no bookmakers",
    stubs,
    BOARD.basketball_nba.map((g) => ({ id: g.id, sportKey: "basketball_nba", homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: g.commenceTime, bookmakers: [] }))
  );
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
