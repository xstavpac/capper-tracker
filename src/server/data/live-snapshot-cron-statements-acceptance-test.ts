// The live-snapshots cron against a real Postgres: the statements a run issues, the rows it
// writes, and that each row carries the value the /picks page computes (computeLivePortfolio over
// every slate row) - which checks the SQL (key normalization, the keyed join, the per-user and
// per-sport sums, the write rule) on real data.
//
//   idle (no pick could move)        -> 1 statement (the gate), nothing written
//   live run                         -> 3: the gate, the key read, the INSERT ... SELECT (no RETURNING rows)
//   600 live picks over 60 users     -> every user gets a row (no 500 cap)
//   keys                             -> one per market, however many users hold it; 85.5 written as
//                                       '85.50', NULL vs '' details, NULL lines / sides all match
//   stop rule                        -> only finals awaiting a grade left: no row
//   final row                        -> one source-4 row once every handled pick is graded (an MLP or
//                                       an EPL pick still pending doesn't hold it), then nothing
//   unsupported league alone         -> never a row
//   rollup + cleanup                 -> 2 statements; slates 3+ days old keep the last row per
//                                       15 minutes and the final row; 31-day-old slates go
//
// Query-logging harness: a PrismaClient with query events is installed as the app's client
// (globalThis.prisma, reused by lib/prisma.ts) before any app module loads; drainQueryLog closes
// each counting window. No network: the score feed is passed in.
//
// DB-backed and WRITING: ids prefixed `__LiveSnapCron__`, deleted by exact id (snapshots go with
// their user, ON DELETE CASCADE). Refuses to run unless DATABASE_URL is local. The cleanup step
// deletes every live_snapshots row more than 30 days old in that local database - throwaway rows.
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

const PREFIX = "__LiveSnapCron__";
const H = 3600_000;
const created = { users: [] as string[], sports: [] as string[] };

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
  const { addDaysToDateKey, easternDateRange, easternDefaultDayKey } = await import("@/lib/dates");
  const { computeLivePortfolio } = await import("@/lib/live-portfolio");
  const { decodeBySport } = await import("@/lib/live-snapshot-by-sport");
  const { toLivePortfolioRows } = await import("@/server/data/live-portfolio-rows");
  const { toClientScores } = await import("@/server/data/odds");
  const { runLiveSnapshots, maintainLiveSnapshots, MAINTENANCE_STEPS, FINAL_SOURCE, LIVE_SOURCE } = await import("@/server/data/live-snapshot-cron");

  const now = new Date();
  const slate = easternDefaultDayKey(now);
  const { start: slateStart, end: slateEnd } = easternDateRange(slate, slate);
  // Started games inside today's slate (the default day runs to 4 AM ET, past the slate's midnight end).
  const anchor = Math.min(now.getTime() - 0.5 * H, slateEnd.getTime() - 0.5 * H);
  const LIVE = ["Los Angeles Lakers", "Boston Celtics"] as const;
  const FINAL = ["Denver Nuggets", "Utah Jazz"] as const;
  const nbaGames = [
    { id: PREFIX + "g1", homeTeam: LIVE[0], awayTeam: LIVE[1], status: "live", period: 3, clock: "5:00", commenceTime: new Date(anchor).toISOString(), scores: [{ name: LIVE[0], score: "50" }, { name: LIVE[1], score: "40" }], segments: [{ home: 20, away: 15 }, { home: 20, away: 15 }, { home: 10, away: 10 }], inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: now.toISOString() },
    { id: PREFIX + "g2", homeTeam: FINAL[0], awayTeam: FINAL[1], status: "final", period: 4, commenceTime: new Date(anchor - 2 * H).toISOString(), scores: [{ name: FINAL[0], score: "101" }, { name: FINAL[1], score: "99" }], inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: now.toISOString() },
  ] as unknown as ScoreGame[];
  const deps = { getScores: async (sportKey: string) => (sportKey === "basketball_nba" ? nbaGames : []) };
  const scores = { basketball_nba: toClientScores(nbaGames) };

  // ---- sports, users
  const sportId = async (name: string) => {
    const s = await logged.sport.findUnique({ where: { name }, select: { id: true } });
    if (s) return s.id;
    const id = (await logged.sport.create({ data: { name }, select: { id: true } })).id;
    created.sports.push(id);
    return id;
  };
  const NBA = await sportId("NBA");
  const EPL = await sportId("EPL");
  const capperOf = new Map<string, string>();
  const makeUser = async (tag: string) => {
    const id = PREFIX + tag;
    await logged.user.create({ data: { id, supabaseId: id + "-sb", email: id + "@example.invalid" } });
    created.users.push(id);
    await logged.capper.create({ data: { id: id + "-c", userId: id, name: id, source: "OTHER" } });
    capperOf.set(id, id + "-c");
    return id;
  };

  type Seed = {
    status?: "PENDING" | "WIN" | "LOSS" | "PUSH";
    odds?: number;
    units?: number;
    teams?: readonly [string, string];
    at?: number;
    side?: "HOME" | "AWAY" | null;
    betType?: "MONEYLINE" | "SPREAD" | "TOTAL" | "MLP" | "PLAYER_PROP";
    detail?: string | null;
    line?: number | null;
    sport?: string;
  };
  let n = 0;
  const pickData = (userId: string, s: Seed) => {
    const status = s.status ?? "PENDING";
    return {
      id: PREFIX + "p" + ++n,
      userId,
      capperId: capperOf.get(userId)!,
      sportId: s.sport ?? NBA,
      homeTeam: (s.teams ?? LIVE)[0],
      awayTeam: (s.teams ?? LIVE)[1],
      betType: s.betType ?? "MONEYLINE",
      betDetail: s.detail === undefined ? null : s.detail,
      line: s.line ?? null,
      pickedSide: s.side === undefined ? "HOME" : s.side,
      odds: s.odds ?? -110,
      units: s.units ?? 1,
      gameTime: new Date(s.at ?? anchor),
      status,
      gradedAt: status === "PENDING" ? null : now,
    } as const;
  };
  const seed = async (userId: string, seeds: Seed[]) => {
    const data = seeds.map((s) => pickData(userId, s));
    await logged.pick.createMany({ data });
    return data.map((d) => d.id);
  };
  const ownRows = (userId: string) =>
    logged.liveSnapshot.findMany({ where: { userId }, select: { id: true, netCents: true, winning: true, losing: true, tied: true, pending: true, awaitingGrade: true, graded: true, source: true, bySport: true, ts: true, slateDate: true }, orderBy: { id: "asc" } });
  const pageValue = async (userId: string, sportFilter?: string) => {
    // Today's slate only, as the page loads it.
    const all = await logged.pick.findMany({
      where: { userId, gameTime: { gte: slateStart, lt: slateEnd }, ...(sportFilter ? { sportId: sportFilter } : {}) },
      select: { id: true, units: true, odds: true, betType: true, betDetail: true, line: true, period: true, pickedSide: true, homeTeam: true, awayTeam: true, gameTime: true, gameNumber: true, status: true, sport: { select: { name: true } } },
    });
    const p = computeLivePortfolio(toLivePortfolioRows(all), scores, now);
    return { netCents: Math.round(p.netUnits * 100), winning: p.counts.winning, losing: p.counts.losing, tied: p.counts.tied, pending: p.counts.pending, awaitingGrade: p.counts.awaitingGrade, graded: p.counts.settled };
  };
  const rowValue = (r: Awaited<ReturnType<typeof ownRows>>[number]) => ({ netCents: r.netCents, winning: r.winning, losing: r.losing, tied: r.tied, pending: r.pending, awaitingGrade: r.awaitingGrade, graded: r.graded });
  const run = () => counted(() => runLiveSnapshots(now, deps));
  const maintenanceStatements = (s: { maintenance: unknown }) => (s.maintenance ? 2 : 0);

  // ---- idle: nothing of ours yet
  {
    const { value, statements } = await run();
    if (value.liveSports.length === 0 && value.gradedSports.length === 0) {
      check("idle: 1 statement (the gate), nothing read or written", [statements.length - maintenanceStatements(value), value.idle, value.liveRows], [1, true, 0]);
      check("...the gate reads picks by sport + status + gameTime and returns only sports that pass", /FROM sports s WHERE s\.name = ANY\(\$\d+::text\[\]\)\) g\s+WHERE g\.live OR g\.graded/.test(statements[0] ?? ""), true);
    } else console.log("NOTE: this database already has live picks of its own; the idle check is skipped");
  }

  // ---- fixtures
  const A = await makeUser("A"); // mixed slate
  const B = await makeUser("B"); // the same markets as A, other stakes
  const C = await makeUser("C"); // only a final awaiting its grade (had a live row earlier)
  const D = await makeUser("D"); // an MLP pending + graded (had a live row earlier)
  const E = await makeUser("E"); // an EPL pick pending + graded (had a live row earlier)
  const F = await makeUser("F"); // an EPL pick only
  const mixed: Seed[] = [
    { status: "WIN", odds: -110, teams: FINAL, at: anchor - 2 * H },
    { status: "WIN", odds: 150, units: 1.5, teams: FINAL, at: anchor - 2 * H, side: "AWAY" },
    { status: "WIN", odds: 0, teams: FINAL, at: anchor - 2 * H },
    { status: "LOSS", odds: -120, units: 2, teams: FINAL, at: anchor - 2 * H },
    { status: "PUSH", teams: FINAL, at: anchor - 2 * H, betType: "SPREAD", detail: "Nuggets -2", line: -2 },
    { odds: -145, units: 1.25 }, // Lakers ML, up 10: winning (betDetail NULL)
    { odds: -145, units: 1.25, detail: "" }, // the same market with an empty detail: its own key, also winning
    { odds: 125, side: "AWAY" }, // Celtics ML: losing
    { betType: "TOTAL", detail: "Under 85.5", line: 85.5, side: null }, // 90 already past 85.5: losing (line rewritten as '85.50' below)
    { betType: "TOTAL", detail: "Over 180.5", line: 180.5, side: null }, // open over: pending, can still move
    { betType: "SPREAD", detail: "Lakers -5.5", line: -5.5 }, // Q3 up 10: winning
    { odds: -160, units: 1.6, teams: FINAL, at: anchor - 2 * H }, // final, awaiting grade: AW
    { betType: "PLAYER_PROP", detail: "LeBron James Over 25.5 Points", line: 25.5, side: null }, // live, no settle: pending
    { betType: "MLP", detail: "3-leg MLP", odds: 600 }, // never a key
    { sport: EPL, teams: ["Arsenal", "Chelsea"], odds: 120 }, // no feed: pending
    { at: slateEnd.getTime() + H }, // tomorrow: not on this slate
  ];
  const aIds = await seed(A, mixed);
  await seed(B, mixed.map((s) => ({ ...s, units: (s.units ?? 1) + 0.5, odds: s.odds === 0 ? 0 : (s.odds ?? -110) - 5 })));
  // The same line, written as the string '85.50': one float8, one key.
  await logged.$executeRawUnsafe(`UPDATE picks SET line = '85.50'::float8 WHERE id = $1`, aIds[8]);
  const cIds = await seed(C, [{ status: "WIN", teams: FINAL, at: anchor - 2 * H }, { odds: -160, teams: FINAL, at: anchor - 2 * H }]);
  await seed(D, [{ status: "WIN", teams: FINAL, at: anchor - 2 * H }, { status: "LOSS", teams: FINAL, at: anchor - 2 * H }, { betType: "MLP", detail: "4-leg MLP", odds: 900 }]);
  await seed(E, [{ status: "WIN", teams: FINAL, at: anchor - 2 * H }, { sport: EPL, teams: ["Arsenal", "Chelsea"], at: anchor - 2 * H }]);
  await seed(F, [{ sport: EPL, teams: ["Arsenal", "Chelsea"] }]);
  // C, D and E wrote live rows earlier today (an open live stretch, no final yet).
  for (const u of [C, D, E]) {
    await logged.liveSnapshot.create({ data: { userId: u, slateDate: new Date(slate + "T00:00:00.000Z"), ts: new Date(now.getTime() - H), netCents: 0, winning: 1, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, graded: 1, source: LIVE_SOURCE } });
  }

  // ---- a live run
  {
    const { value, statements } = await run();
    check("live run: 3 statements (gate, key read, INSERT ... SELECT)", statements.length - maintenanceStatements(value), 3);
    check("...the key read is one grouped DISTINCT over picks, PENDING, no MLP", /FROM \(\s*SELECT DISTINCT[\s\S]*JOIN picks p ON p\."sportId" = w\.sid AND p\.status = 'PENDING' AND p\."betType" <> 'MLP'[\s\S]*GROUP BY/.test(statements[1] ?? ""), true);
    check("...the write is one INSERT ... SELECT that returns one summary row (RETURNING source stays in SQL)", /^\s*WITH o AS[\s\S]*INSERT INTO live_snapshots[\s\S]*RETURNING source\s*\)\s*SELECT \(SELECT count\(\*\) FROM pu\)/.test(statements[2] ?? ""), true);
    // A's pending NBA markets: ML (NULL detail), ML (''), Celtics ML, Under 85.5, Over 180.5, Lakers -5.5, Nuggets AW, the prop.
    check("...one key per market: A and B hold the same 8 NBA markets -> 8 keys", value.keys, 8);
    const a = (await ownRows(A)).filter((r) => r.slateDate.toISOString().slice(0, 10) === slate);
    check("A: one live row", a.map((r) => r.source), [LIVE_SOURCE]);
    check("A: the row == the page's value (net cents and the six counts)", a[0] && rowValue(a[0]), await pageValue(A));
    const bs = decodeBySport(a[0]?.bySport);
    check("A: bySport NBA == the page's value over the NBA picks alone", bs?.NBA, await pageValue(A, NBA));
    check("A: bySport EPL == the page's value over the EPL pick", bs?.EPL, await pageValue(A, EPL));
    check("A: the normalization held - Under 85.5 ('85.50') losing, both Lakers MLs (NULL / '' detail) winning", [a[0]?.losing, a[0]?.winning], [2, 3]);
    const b = await ownRows(B);
    check("B: the same markets, its own stakes: its row == its page value", b[0] && rowValue(b[0]), await pageValue(B));
    check("C: only a final awaiting its grade: no row (no flat tail)", (await ownRows(C)).length, 1);
    check("D: an MLP pending + graded: the final row (the MLP doesn't hold it)", (await ownRows(D)).map((r) => r.source), [LIVE_SOURCE, FINAL_SOURCE]);
    check("...the final row still counts the MLP as pending", (await ownRows(D))[1]?.pending, 1);
    check("E: an EPL pick pending + graded: the final row", (await ownRows(E)).map((r) => r.source), [LIVE_SOURCE, FINAL_SOURCE]);
    check("F: an EPL pick alone: never a row", (await ownRows(F)).length, 0);
  }

  // ---- C's last pick graded: its final row; then nothing more for anyone finished
  await logged.pick.update({ where: { id: cIds[1] }, data: { status: "WIN", gradedAt: now } });
  {
    await run();
    const c = await ownRows(C);
    check("C graded: one final row with the official net", [c.map((r) => r.source), c[1]?.netCents], [[LIVE_SOURCE, FINAL_SOURCE], await pageValue(C).then((v) => v.netCents)]);
    await run();
    check("the next run: still one final row each for C, D, E (no flat rows all evening)", [(await ownRows(C)).length, (await ownRows(D)).length, (await ownRows(E)).length], [2, 2, 2]);
    check("F: still nothing", (await ownRows(F)).length, 0);
  }

  // ---- no cap: 600 live picks over 60 users
  {
    const users: string[] = [];
    for (let i = 0; i < 60; i++) users.push(await makeUser("cap" + i));
    for (const u of users) await seed(u, Array.from({ length: 10 }, (_, k) => ({ odds: -110 - k, units: 1 + k * 0.1 })));
    const { value } = await run();
    const rows = await logged.liveSnapshot.count({ where: { userId: { in: users } } });
    check("600 live picks over 60 users (past the old 500 cap): every user gets a row", rows, 60);
    check("...and still one key for all 600 picks of that market", value.codes.W !== undefined && value.keys <= 9, true);
  }

  // ---- rollup + cleanup
  {
    const today = slate;
    const d3 = addDaysToDateKey(today, -3);
    const d2 = addDaysToDateKey(today, -2);
    const d30 = addDaysToDateKey(today, -30);
    const d31 = addDaysToDateKey(today, -31);
    const base = Date.UTC(2026, 0, 1, 0, 0, 0); // on a 15-minute boundary
    const mk = (day: string, ms: number, source: number) => ({ userId: A, slateDate: new Date(day + "T00:00:00.000Z"), ts: new Date(ms), netCents: Math.round(ms / 1000) % 1000, winning: 0, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, graded: 0, source });
    const five = (day: string) => Array.from({ length: 12 }, (_, i) => mk(day, base + i * 5 * 60_000, LIVE_SOURCE)); // 00:00 .. 00:55
    await logged.liveSnapshot.createMany({ data: [...five(d3), mk(d3, base + 56 * 60_000, FINAL_SOURCE), ...five(d2), mk(d30, base, LIVE_SOURCE), mk(d31, base, LIVE_SOURCE)] });
    const steps = [];
    for (let step = 0; step < MAINTENANCE_STEPS; step++) steps.push(await counted(() => maintainLiveSnapshots(now, step)));
    check("maintenance: 4 steps, one DELETE each (rollup today-3, -4, -5, then the 30-day cleanup)", steps.map((s) => [s.statements.length, s.statements.every((q) => /^\s*DELETE FROM live_snapshots/.test(q))]), [[1, true], [1, true], [1, true], [1, true]]);
    check("...step slates", steps.map((s) => s.value.slate), [d3, addDaysToDateKey(today, -4), addDaysToDateKey(today, -5), null]);
    const value = { rolledUp: steps[0].value.rolledUp };
    const left = await logged.liveSnapshot.findMany({ where: { userId: A, slateDate: { in: [d3, d2, d30, d31].map((d) => new Date(d + "T00:00:00.000Z")) } }, select: { slateDate: true, ts: true, source: true }, orderBy: { ts: "asc" } });
    const on = (d: string) => left.filter((r) => r.slateDate.toISOString().slice(0, 10) === d).map((r) => [new Date(r.ts).toISOString().slice(11, 16), r.source]);
    check("today-3: the last row of each 15-minute bucket, plus the final row", on(d3), [["00:10", 1], ["00:25", 1], ["00:40", 1], ["00:56", 4]]);
    check("today-2: untouched (5-minute resolution for the 3-day chart)", on(d2).length, 12);
    check("today-30 kept, today-31 deleted", [on(d30).length, on(d31).length], [1, 0]);
    check("...rolledUp counts the bucket deletes (12 - 3 on today-3 for this user, at least)", value.rolledUp >= 9, true);
  }
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    try {
      if (created.users.length > 0) {
        await logged.pick.deleteMany({ where: { userId: { in: created.users } } });
        await logged.capper.deleteMany({ where: { userId: { in: created.users } } });
        await logged.user.deleteMany({ where: { id: { in: created.users } } });
      }
      if (created.sports.length > 0) await logged.sport.deleteMany({ where: { id: { in: created.sports } } });
    } finally {
      await logged.$disconnect();
    }
    if (failures > 0) {
      console.log(`\n${failures} failure(s)`);
      process.exitCode = 1;
    } else console.log("\nALL CHECKS PASSED");
  });
