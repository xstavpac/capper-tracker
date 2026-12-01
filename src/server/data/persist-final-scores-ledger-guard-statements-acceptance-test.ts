// persistFinalScores against a real Postgres: exactly how many statements touch
// odds_snapshots when it decides whether to read today's snapshot for ledger
// fields (favTeam / totalLine). The guard (finalCanLedgerFromTodaySnapshot) only
// lets a final from TODAY's ET day trigger that read.
//
//   every unledgered final is from an earlier ET day (incl. one that started
//   before midnight ET and went final after it)        -> 0 odds_snapshots statements
//   a today final needs a ledger                         -> exactly 1
//   rerun once the today final is ledgered (past-day
//   finals still null)                                   -> 0  (the old rule read 1 here)
//
// and the rows written: the today final takes its ledger from today's snapshot,
// the past-day finals stay null (the known pre-existing gap - only today's
// snapshot is ever consulted, so they never get one).
//
// Query-logging harness: a PrismaClient with query events is installed as the app's
// client (globalThis.prisma, reused by lib/prisma.ts) before any app module loads;
// drainQueryLog closes each counting window. No network: the MLB feeds are served by
// mockFetch, and the clock is frozen so the scenario doesn't depend on the calendar.
//
// DB-backed and WRITING: game_results / odds_snapshots rows for fixture ids only,
// deleted by id. Refuses to run unless DATABASE_URL is local, and SKIPs if real odds
// snapshots already exist for the fixture days.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/persist-final-scores-ledger-guard-statements-acceptance-test.ts
import { PrismaClient } from "@prisma/client";
import { drainQueryLog } from "@/server/data/query-log-drain";
import { mockFetch } from "@/server/data/__fixtures__/mock-fetch";

const queries: string[] = [];
const logged = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
logged.$on("query", (e) => queries.push(e.query));
(globalThis as unknown as { prisma: PrismaClient }).prisma = logged;
const drain = () => drainQueryLog(logged, queries);

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
}

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}

const SPORT = "baseball_mlb";
const TODAY = "2026-06-16";
const YESTERDAY = "2026-06-15";
// 12:00 ET on 2026-06-16. Each run steps an hour (the live-scores memo expires) and stays on that ET day.
let now = Date.parse("2026-06-16T16:00:00Z");

const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(now);
    else super(...(args as [string]));
  }
  static now() {
    return now;
  }
}

type Fx = { pk: number; home: string; away: string; hs: number; as: number; at: string };
// 13:05 ET on 2026-06-15.
const G_PAST = { pk: 991101, home: "Boston Red Sox", away: "New York Yankees", hs: 5, as: 3, at: "2026-06-15T17:05:00Z" } as Fx;
// 22:30 ET on 2026-06-15, final after midnight: still a past-day final.
const G_PAST_LATE = { pk: 991102, home: "Seattle Mariners", away: "Oakland Athletics", hs: 2, as: 1, at: "2026-06-16T02:30:00Z" } as Fx;
// 10:05 ET on 2026-06-16 - today.
const G_TODAY = { pk: 991103, home: "Chicago Cubs", away: "St. Louis Cardinals", hs: 2, as: 7, at: "2026-06-16T14:05:00Z" } as Fx;
const IDS = [G_PAST, G_PAST_LATE, G_TODAY].map((g) => String(g.pk));

let slate: Fx[] = [];
const net = mockFetch((url) => {
  if (url.hostname === "statsapi.mlb.com" && url.pathname === "/api/v1/schedule") {
    return {
      dates: [
        {
          games: slate.map((g) => ({
            gamePk: g.pk,
            gameDate: g.at,
            gameNumber: 1,
            doubleHeader: "N",
            status: { abstractGameState: "Final", codedGameState: "F" },
            teams: { home: { team: { name: g.home }, score: g.hs }, away: { team: { name: g.away }, score: g.as } },
            linescore: { innings: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ num: n, home: { runs: n === 1 ? 1 : 0 }, away: { runs: n === 2 ? 2 : 0 } })) },
          })),
        },
      ],
    };
  }
  if (url.hostname === "statsapi.mlb.com" && url.pathname.endsWith("/feed/live")) {
    return { liveData: { linescore: { innings: [1, 2, 3, 4, 5].map((n) => ({ num: n, home: { runs: n === 1 ? 1 : 0 }, away: { runs: n === 2 ? 2 : 0 } })) } } };
  }
  // Anything else the MLB path asks for (e.g. records) gets an empty 404, which it tolerates.
  return new Response("not found", { status: 404 });
});

const oddsGame = (g: Fx, homePrice: number, awayPrice: number, total: number) => ({
  id: "odds-" + g.pk,
  sport_key: SPORT,
  commenceTime: g.at,
  homeTeam: g.home,
  awayTeam: g.away,
  bookmakers: [
    {
      key: "book",
      title: "Book",
      markets: [
        { key: "h2h", outcomes: [{ name: g.home, price: homePrice }, { name: g.away, price: awayPrice }] },
        { key: "totals", outcomes: [{ name: "Over", price: -110, point: total }, { name: "Under", price: -110, point: total }] },
      ],
    },
  ],
});

const createdSnapshotIds: string[] = [];

async function cleanup() {
  await logged.gameResult.deleteMany({ where: { sportKey: SPORT, externalId: { in: IDS } } });
  if (createdSnapshotIds.length) await logged.oddsSnapshot.deleteMany({ where: { id: { in: createdSnapshotIds } } });
}

async function counted(persist: (sport: string) => Promise<number>, games: Fx[]) {
  now += 3600_000;
  slate = games;
  await drain();
  queries.length = 0;
  (globalThis as { Date: unknown }).Date = FakeDate;
  let written: number;
  try {
    written = await persist(SPORT);
  } finally {
    (globalThis as { Date: unknown }).Date = RealDate;
  }
  await drain();
  const statements = queries.splice(0);
  return { written, oddsStatements: statements.filter((q) => q.includes("odds_snapshots")).length };
}

async function ledgerRows() {
  const rows = await logged.gameResult.findMany({
    where: { sportKey: SPORT, externalId: { in: IDS } },
    select: { externalId: true, favTeam: true, totalLine: true },
    orderBy: { externalId: "asc" },
  });
  return rows.map((r) => [r.externalId, r.favTeam, r.totalLine]);
}

async function main() {
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost/127.0.0.1.");
    return;
  }
  const existing = await logged.oddsSnapshot.findMany({ where: { sportKey: SPORT, fetchDate: { in: [TODAY, YESTERDAY] } }, select: { id: true } });
  if (existing.length > 0) {
    console.log(`SKIP: ${existing.length} MLB odds snapshot(s) already exist locally for ${YESTERDAY}/${TODAY} - not touching them.`);
    return;
  }
  const { persistFinalScores } = await import("@/server/data/grading");
  await cleanup();

  // Today's snapshot prices G_TODAY. Yesterday's prices the two past-day games: it is never
  // consulted (only today's snapshot is), which is why they stay null.
  for (const [fetchDate, data] of [
    [TODAY, [oddsGame(G_TODAY, 120, -140, 9)]],
    [YESTERDAY, [oddsGame(G_PAST, -150, 130, 8.5), oddsGame(G_PAST_LATE, -110, -110, 7.5)]],
  ] as const) {
    const row = await logged.oddsSnapshot.create({ data: { sportKey: SPORT, fetchDate, data: data as never }, select: { id: true } });
    createdSnapshotIds.push(row.id);
  }

  const pastOnly = await counted(persistFinalScores, [G_PAST, G_PAST_LATE]);
  check("past-day finals only: zero odds_snapshots statements", pastOnly.oddsStatements, 0);
  check("past-day finals only: both finals written", pastOnly.written, 2);
  check("past-day finals only: ledgers null", await ledgerRows(), [
    [String(G_PAST.pk), null, null],
    [String(G_PAST_LATE.pk), null, null],
  ]);

  const withToday = await counted(persistFinalScores, [G_PAST, G_PAST_LATE, G_TODAY]);
  check("a today final needs a ledger: exactly one odds_snapshots statement", withToday.oddsStatements, 1);
  check("today final ledgered from today's snapshot; past-day finals still null", await ledgerRows(), [
    [String(G_PAST.pk), null, null],
    [String(G_PAST_LATE.pk), null, null],
    [String(G_TODAY.pk), "St. Louis Cardinals", 9],
  ]);

  const rerun = await counted(persistFinalScores, [G_PAST, G_PAST_LATE, G_TODAY]);
  check("rerun, only past-day finals unledgered: zero odds_snapshots statements", rerun.oddsStatements, 0);
  check("rerun: all three finals still counted", rerun.written, 3);

  check("no unexpected network requests", net.unexpected, []);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    (globalThis as { Date: unknown }).Date = RealDate;
    await cleanup().catch(() => {});
    await logged.$disconnect();
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
