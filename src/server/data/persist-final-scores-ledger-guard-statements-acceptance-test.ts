// persistFinalScores against a real Postgres: exactly how many statements touch
// odds_snapshots when it reads boards for ledger fields (favTeam / totalLine), and
// which board each final takes them from. ledgerSnapshotDay keys each final on its
// own ET START day: today's board (getBoardOddsForSport), yesterday's projection
// (getYesterdayOddsForSport), or - older than yesterday - no read at all.
//
//   only a final older than yesterday is unledgered      -> 0 odds_snapshots statements
//   yesterday's finals need a ledger (incl. one that
//   started 22:30 ET and went final after midnight)      -> exactly 1 (yesterday's projection)
//   a today final needs a ledger (yesterday's done)      -> exactly 1 (today's board)
//   rerun, only the older-than-yesterday final still
//   null                                                 -> 0
//
// and the rows written: each final takes its ledger from its own day's board; the
// older final stays null even though its day's row exists (a backfill's job).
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
const OLDER = "2026-06-14";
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
// 19:05 ET on 2026-06-14 - older than yesterday.
const G_OLD = { pk: 991100, home: "Houston Astros", away: "Texas Rangers", hs: 4, as: 6, at: "2026-06-14T23:05:00Z" } as Fx;
// 13:05 ET on 2026-06-15.
const G_PAST = { pk: 991101, home: "Boston Red Sox", away: "New York Yankees", hs: 5, as: 3, at: "2026-06-15T17:05:00Z" } as Fx;
// 22:30 ET on 2026-06-15, final after midnight: still a past-day final.
const G_PAST_LATE = { pk: 991102, home: "Seattle Mariners", away: "Oakland Athletics", hs: 2, as: 1, at: "2026-06-16T02:30:00Z" } as Fx;
// 10:05 ET on 2026-06-16 - today.
const G_TODAY = { pk: 991103, home: "Chicago Cubs", away: "St. Louis Cardinals", hs: 2, as: 7, at: "2026-06-16T14:05:00Z" } as Fx;
const IDS = [G_OLD, G_PAST, G_PAST_LATE, G_TODAY].map((g) => String(g.pk));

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
  const existing = await logged.oddsSnapshot.findMany({ where: { sportKey: SPORT, fetchDate: { in: [TODAY, YESTERDAY, OLDER] } }, select: { id: true } });
  if (existing.length > 0) {
    console.log(`SKIP: ${existing.length} MLB odds snapshot(s) already exist locally for ${OLDER}/${YESTERDAY}/${TODAY} - not touching them.`);
    return;
  }
  const { persistFinalScores } = await import("@/server/data/grading");
  await cleanup();

  // One row per ET day, each pricing that day's games. The OLDER row exists on purpose:
  // grading must still never read it.
  for (const [fetchDate, data] of [
    [TODAY, [oddsGame(G_TODAY, 120, -140, 9)]],
    [YESTERDAY, [oddsGame(G_PAST, -150, 130, 8.5), oddsGame(G_PAST_LATE, -110, -105, 7.5)]],
    [OLDER, [oddsGame(G_OLD, -125, 105, 8)]],
  ] as const) {
    const row = await logged.oddsSnapshot.create({ data: { sportKey: SPORT, fetchDate, data: data as never }, select: { id: true } });
    createdSnapshotIds.push(row.id);
  }

  const oldOnly = await counted(persistFinalScores, [G_OLD]);
  check("only an older-than-yesterday final: zero odds_snapshots statements", oldOnly.oddsStatements, 0);
  check("only an older-than-yesterday final: written, ledger null", [oldOnly.written, await ledgerRows()], [1, [[String(G_OLD.pk), null, null]]]);

  const pastOnly = await counted(persistFinalScores, [G_OLD, G_PAST, G_PAST_LATE]);
  check("yesterday's finals: exactly one odds_snapshots statement (yesterday's projection)", pastOnly.oddsStatements, 1);
  check("yesterday's finals: all three finals written", pastOnly.written, 3);
  check("yesterday's finals ledgered from yesterday's board (incl. the 22:30 ET tip); older final still null", await ledgerRows(), [
    [String(G_OLD.pk), null, null],
    [String(G_PAST.pk), G_PAST.home, 8.5],
    [String(G_PAST_LATE.pk), G_PAST_LATE.home, 7.5],
  ]);

  const withToday = await counted(persistFinalScores, [G_OLD, G_PAST, G_PAST_LATE, G_TODAY]);
  check("a today final needs a ledger: exactly one odds_snapshots statement (today's board)", withToday.oddsStatements, 1);
  check("today final ledgered from today's board; yesterday's untouched; older still null", await ledgerRows(), [
    [String(G_OLD.pk), null, null],
    [String(G_PAST.pk), G_PAST.home, 8.5],
    [String(G_PAST_LATE.pk), G_PAST_LATE.home, 7.5],
    [String(G_TODAY.pk), "St. Louis Cardinals", 9],
  ]);

  const rerun = await counted(persistFinalScores, [G_OLD, G_PAST, G_PAST_LATE, G_TODAY]);
  check("rerun, only the older final unledgered: zero odds_snapshots statements", rerun.oddsStatements, 0);
  check("rerun: all four finals still counted", rerun.written, 4);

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
