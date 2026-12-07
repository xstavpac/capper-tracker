// The grade-picks cron's live snapshot against a real Postgres: exactly which
// statements it adds per run, and that the row it writes carries the value the
// /picks page computes (computeLivePortfolio over every slate row) - which checks
// the SQL aggregate (readSlateTotals: WIN cents, losses, counts) on real data.
//
//   no user with a live pick         -> 0 statements
//   live user, no retry-waiting pick -> 2: the totals aggregate, the INSERT
//   live user + a retry-waiting pick -> 3: + the narrow retry read
//   cleanup outside the 6 AM CT hour -> 0; inside it -> 1 (a date-scoped DELETE of slates over 30 days old)
//
// Query-logging harness: a PrismaClient with query events is installed as the app's
// client (globalThis.prisma, reused by lib/prisma.ts) before any app module loads;
// drainQueryLog closes each counting window. No network: the score feed is passed in.
//
// DB-backed and WRITING: ids prefixed `__LiveSnap__`, deleted by exact id (the
// user's snapshots go with the user, ON DELETE CASCADE). Refuses to run unless
// DATABASE_URL is local. The cleanup step deletes every live_snapshots row of a
// slate more than 30 days before 2026-12-01 in that local database - throwaway rows by design.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/live-snapshot-cron-statements-acceptance-test.ts
import { PrismaClient } from "@prisma/client";
import type { ScoreGame } from "@/server/data/odds";
import { drainQueryLog } from "@/server/data/query-log-drain";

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

const PREFIX = "__LiveSnap__";
const USER_ID = PREFIX + "user";
const CAPPER_ID = PREFIX + "capper";
const H = 3600_000;
const created = { picks: [] as string[], sports: [] as string[], userCreated: false, capperCreated: false };

async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; statements: string[] }> {
  await drain();
  queries.length = 0;
  const value = await fn();
  await drain();
  return { value, statements: queries.splice(0) };
}

async function main() {
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost/127.0.0.1.");
    return;
  }
  const { easternDateRange, easternDefaultDayKey } = await import("@/lib/dates");
  const { computeLivePortfolio } = await import("@/lib/live-portfolio");
  const { toLivePortfolioRows } = await import("@/server/data/live-portfolio-rows");
  const { toClientScores } = await import("@/server/data/odds");
  const { DUE_PENDING_PICK_SELECT } = await import("@/server/data/grading");
  const { writeCronLiveSnapshots, cleanupLiveSnapshots } = await import("@/server/data/live-snapshot-cron");

  const now = new Date();
  const slate = easternDefaultDayKey(now);
  const { end: slateEnd } = easternDateRange(slate, slate);
  // Started games inside today's slate (the default day runs to 4 AM ET, past the slate's midnight end).
  const anchor = Math.min(now.getTime() - 0.5 * H, slateEnd.getTime() - 0.5 * H);
  const LIVE = ["Los Angeles Lakers", "Boston Celtics"] as const;
  const FINAL = ["Denver Nuggets", "Utah Jazz"] as const;
  const games = [
    { id: PREFIX + "g1", homeTeam: LIVE[0], awayTeam: LIVE[1], status: "live", period: 3, commenceTime: new Date(anchor).toISOString(), scores: [{ name: LIVE[0], score: "50" }, { name: LIVE[1], score: "40" }], inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: now.toISOString() },
    { id: PREFIX + "g2", homeTeam: FINAL[0], awayTeam: FINAL[1], status: "final", period: 4, commenceTime: new Date(anchor - 2 * H).toISOString(), scores: [{ name: FINAL[0], score: "101" }, { name: FINAL[1], score: "99" }], inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: now.toISOString() },
  ] as unknown as ScoreGame[];

  // ---- fixture
  const existingSport = await logged.sport.findUnique({ where: { name: "NBA" }, select: { id: true } });
  const sportId = existingSport?.id ?? (await logged.sport.create({ data: { name: "NBA" }, select: { id: true } })).id;
  if (!existingSport) created.sports.push(sportId);
  await logged.user.create({ data: { id: USER_ID, supabaseId: USER_ID + "-sb", email: USER_ID + "@example.invalid" } });
  created.userCreated = true;
  await logged.capper.create({ data: { id: CAPPER_ID, userId: USER_ID, name: CAPPER_ID, source: "OTHER" } });
  created.capperCreated = true;

  type Seed = { status: "PENDING" | "WIN" | "LOSS" | "PUSH"; odds: number; units: number; teams: readonly [string, string]; at: number; side?: "HOME" | "AWAY"; spread?: number };
  const seeds: Seed[] = [
    { status: "WIN", odds: -110, units: 1, teams: FINAL, at: anchor - 2 * H },
    { status: "WIN", odds: 150, units: 1.5, teams: FINAL, at: anchor - 2 * H, side: "AWAY" },
    { status: "WIN", odds: -137, units: 0.75, teams: FINAL, at: anchor - 2 * H },
    { status: "WIN", odds: 0, units: 1, teams: FINAL, at: anchor - 2 * H },
    { status: "LOSS", odds: -120, units: 2, teams: FINAL, at: anchor - 2 * H },
    { status: "PUSH", odds: -110, units: 1, teams: FINAL, at: anchor - 2 * H, spread: -2 },
    { status: "PENDING", odds: -145, units: 1.25, teams: LIVE, at: anchor }, // winning
    { status: "PENDING", odds: 125, units: 1, teams: LIVE, at: anchor, side: "AWAY" }, // losing
    { status: "PENDING", odds: -160, units: 1.6, teams: FINAL, at: anchor - 2 * H }, // final, awaiting grade
    { status: "PENDING", odds: 110, units: 1, teams: FINAL, at: anchor - 2 * H, side: "AWAY" }, // becomes retry-waiting
  ];
  for (const [i, s] of seeds.entries()) {
    const id = PREFIX + "p" + i;
    await logged.pick.create({
      data: {
        id,
        userId: USER_ID,
        capperId: CAPPER_ID,
        sportId,
        homeTeam: s.teams[0],
        awayTeam: s.teams[1],
        betType: s.spread !== undefined ? "SPREAD" : "MONEYLINE",
        betDetail: s.spread !== undefined ? "Nuggets " + s.spread : null,
        line: s.spread ?? null,
        pickedSide: s.side ?? "HOME",
        odds: s.odds,
        units: s.units,
        gameTime: new Date(s.at),
        status: s.status,
        gradedAt: s.status === "PENDING" ? null : now,
      },
    });
    created.picks.push(id);
  }
  const retryId = created.picks[created.picks.length - 1];
  const select = { ...DUE_PENDING_PICK_SELECT };
  const readOwn = async (excludeRetry: boolean) =>
    logged.pick.findMany({ where: { userId: USER_ID, status: "PENDING", ...(excludeRetry ? { id: { not: retryId } } : {}) }, select });

  // What the page shows for these picks: computeLivePortfolio over every slate row.
  const clientNetCents = async () => {
    const all = await logged.pick.findMany({
      where: { userId: USER_ID },
      select: { id: true, units: true, odds: true, betType: true, betDetail: true, line: true, period: true, pickedSide: true, homeTeam: true, awayTeam: true, gameTime: true, gameNumber: true, status: true },
    });
    const rows = toLivePortfolioRows(all.map((p) => ({ ...p, sport: { name: "NBA" } })));
    return Math.round(computeLivePortfolio(rows, { basketball_nba: toClientScores(games) }, now).netUnits * 100);
  };
  const input = (duePending: Awaited<ReturnType<typeof readOwn>>) => [{ sportKey: "basketball_nba", sportName: "NBA", sportId, games, duePending, gradedIds: [], capped: false }];
  const ownRows = async () => logged.liveSnapshot.findMany({ where: { userId: USER_ID }, select: { id: true, netCents: true, source: true, slateDate: true }, orderBy: { id: "asc" } });

  // ---- no live user: nothing read, nothing written
  {
    const { statements } = await counted(() => writeCronLiveSnapshots([], now));
    check("no user with a live pick: 0 statements", statements.length, 0);
  }

  // ---- a live user, no retry-waiting pick: the aggregate + the INSERT
  {
    const { value, statements } = await counted(async () => writeCronLiveSnapshots(input(await readOwnUncounted(false)), now));
    check("live user: 2 statements (totals aggregate, INSERT)", statements.length, 2);
    check("...the aggregate is one grouped SELECT over picks + pick_grade_failures", /FROM picks p\s+LEFT JOIN pick_grade_failures f[\s\S]*GROUP BY p\."userId"/.test(statements[0] ?? ""), true);
    check("...the INSERT returns nothing", /^\s*INSERT INTO live_snapshots/.test(statements[1] ?? "") && !/RETURNING/i.test(statements[1] ?? ""), true);
    check("...one snapshot written, nothing skipped", [value.written, value.skippedCapped, value.skippedMismatch], [1, [], []]);
    const rows = await ownRows();
    check("...the row's value == the page's (computeLivePortfolio over every slate row)", rows.map((r) => [r.netCents, r.source]), [[await clientNetCents(), 1]]);
  }

  // ---- + a pick waiting on a grading retry: + the narrow retry read
  await logged.pickGradeFailure.create({ data: { pickId: retryId, reason: "test", nextAttemptAt: new Date(now.getTime() + 6 * H) } });
  {
    const { value, statements } = await counted(async () => writeCronLiveSnapshots(input(await readOwnUncounted(true)), now));
    check("live user + a retry-waiting pick: 3 statements (aggregate, retry read, INSERT)", statements.length, 3);
    check("...the retry read selects no column beyond the due-read ones (grading + units, odds) + sportId", /SELECT[\s\S]*FROM "public"\."picks"/.test(statements[1] ?? "") && !/"notes"|"category"|"uniqueKey"/.test(statements[1] ?? ""), true);
    check("...it read just that pick", value.retryRead, 1);
    const rows = await ownRows();
    check("...the new row's value still == the page's", rows[rows.length - 1]?.netCents, await clientNetCents());
  }

  // ---- incomplete rows (a pick the due read didn't reach): skipped, nothing written
  {
    const due = (await readOwnUncounted(true)).slice(1);
    const before = (await ownRows()).length;
    const { value } = await counted(() => writeCronLiveSnapshots(input(due), now));
    check("rows held don't add up to the pending count: skipped and reported", [value.written, value.skippedMismatch.length], [0, 1]);
    check("...nothing inserted", (await ownRows()).length, before);
  }

  // ---- cleanup
  {
    const day = (k: string) => new Date(k + "T00:00:00.000Z");
    const snap = (k: string) =>
      logged.liveSnapshot.create({
        data: { userId: USER_ID, slateDate: day(k), ts: new Date(), netCents: 1, winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, graded: 0, source: 2 },
        select: { id: true },
      });
    // The due run below is on the 2026-12-01 slate: 30 days back is 2026-11-01, the oldest slate kept.
    const old = await snap("2026-01-01");
    const day31 = await snap("2026-10-31");
    const day30 = await snap("2026-11-01");
    const day1 = await snap("2026-11-30");
    const notDue = new Date("2026-12-01T10:00:00Z"); // 4 AM CST
    const r1 = await counted(() => cleanupLiveSnapshots(notDue));
    check("cleanup outside the 6 AM CT hour: 0 statements", [r1.value, r1.statements.length], [null, 0]);
    const due = new Date("2026-12-01T12:05:00Z"); // 6:05 AM CST
    const r2 = await counted(() => cleanupLiveSnapshots(due));
    check("cleanup at 6 AM CT: 1 statement, a date-scoped DELETE", [r2.statements.length, /^\s*DELETE FROM live_snapshots WHERE "slateDate" < \$1::date/.test(r2.statements[0] ?? "")], [1, true]);
    const left = await ownRows();
    check("...slates more than 30 days old are gone", [left.some((r) => r.id === old.id), left.some((r) => r.id === day31.id)], [false, false]);
    check("...the slates of the last 30 days are kept", [left.some((r) => r.id === day30.id), left.some((r) => r.id === day1.id)], [true, true]);
  }

  async function readOwnUncounted(excludeRetry: boolean) {
    const rows = await readOwn(excludeRetry);
    await drain();
    queries.length = 0;
    return rows;
  }
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    try {
      if (created.picks.length > 0) await logged.pick.deleteMany({ where: { id: { in: created.picks } } });
      if (created.capperCreated) await logged.capper.deleteMany({ where: { id: CAPPER_ID } });
      if (created.userCreated) await logged.user.deleteMany({ where: { id: USER_ID } });
      if (created.sports.length > 0) await logged.sport.deleteMany({ where: { id: { in: created.sports } } });
    } finally {
      await logged.$disconnect();
    }
    if (failures > 0) {
      console.log(`\n${failures} failure(s)`);
      process.exitCode = 1;
    } else console.log("\nALL CHECKS PASSED");
  });
