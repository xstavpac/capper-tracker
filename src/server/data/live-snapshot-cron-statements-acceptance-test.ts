// The live-snapshots cron against a real Postgres: the statements a run issues, the rows it
// writes, and that each row carries the value the /picks page computes (computeLivePortfolio over
// every slate row) - which checks the SQL (key normalization, the keyed join, the per-user and
// per-sport sums, the write rule) on real data.
//
//   clock                            -> pinned at 7:30 PM CT, outside the maintenance hour
//   idle (no pick could move)        -> 1 statement (the gate), nothing written
//   live run                         -> 3: the gate, the key read, the INSERT ... SELECT (no RETURNING rows)
//   the 6 AM CT maintenance hour     -> steps 0..3 at 6:00-6:19 (CST and CDT); idle there = 2 (the gate + the
//                                       step's one DELETE), live there = 4 (the 3 above + that DELETE)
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
  // The private-client directory read (viewer-scope.ts listLiveReadClients) is one shared Data Cache entry in a deployed
  // run, read from the database only on a cold cache; outside Next it reaches the database every time, so it is left out.
  return { value, statements: queries.splice(0).filter((q) => !/FROM "public"\."private_clients"/.test(q)) };
}

async function main() {
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
    console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost/127.0.0.1.");
    return;
  }
  const { addDaysToDateKey, easternDateRange, easternDefaultDayKey } = await import("@/lib/dates");
  const { computeLivePortfolio } = await import("@/lib/live-portfolio");
  const { capPulseRows } = await import("@/lib/market-pulse-cap");
  const { decodeBySport } = await import("@/lib/live-snapshot-by-sport");
  const { toLivePortfolioRows } = await import("@/server/data/live-portfolio-rows");
  const { toClientScores } = await import("@/server/data/odds");
  const { runLiveSnapshots, maintainLiveSnapshots, maintenanceStep, chicagoHour, MAINTENANCE_STEPS, FINAL_SOURCE, LIVE_SOURCE } = await import("@/server/data/live-snapshot-cron");

  // A pinned clock: 7:30 PM CT on a Saturday evening slate, outside the cron's 6 AM CT maintenance hour, so
  // every count below is the run's own. (With the real clock, a run between 6:00 and 6:19 CT adds its step's
  // one DELETE; CI at 12:01 UTC read idle 2 and live 4, which the old "minus 2 for maintenance" turned into
  // 0 and 2 - a maintenance step has been one statement since the steps were split.) The maintenance hour has
  // its own cases further down, with their own counts. Only the rows' write ts comes from the database clock (now()), and those are only
  // compared with each other and with rows seeded at this pinned time, which is always earlier.
  const now = new Date("2026-11-15T01:30:00.000Z");
  check("the pinned clock is outside the maintenance hour", [chicagoHour(now), maintenanceStep(now)], [19, null]);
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
    // Market Pulse's line counts each pick at most MARKET_PULSE_UNIT_CAP units, as the Live tab does.
    const p = computeLivePortfolio(capPulseRows(toLivePortfolioRows(all)), scores, now);
    return { netCents: Math.round(p.netUnits * 100), winning: p.counts.winning, losing: p.counts.losing, tied: p.counts.tied, pending: p.counts.pending, awaitingGrade: p.counts.awaitingGrade, graded: p.counts.settled };
  };
  const rowValue = (r: Awaited<ReturnType<typeof ownRows>>[number]) => ({ netCents: r.netCents, winning: r.winning, losing: r.losing, tied: r.tied, pending: r.pending, awaitingGrade: r.awaitingGrade, graded: r.graded });
  const run = () => counted(() => runLiveSnapshots(now, deps));
  const GATE = /FROM sports s WHERE s\.name = ANY\(\$\d+::text\[\]\)\) g\s+WHERE g\.live OR g\.graded/;
  const DELETE = /^\s*DELETE FROM live_snapshots/;

  // ---- idle: nothing of ours yet
  {
    const { value, statements } = await run();
    if (value.liveSports.length === 0 && value.gradedSports.length === 0) {
      check("idle: 1 statement (the gate), nothing read or written, no maintenance", [statements.length, value.idle, value.liveRows, value.maintenance], [1, true, 0, null]);
      check("...the gate reads picks by sport + status + gameTime and returns only sports that pass", GATE.test(statements[0] ?? ""), true);
    } else console.log("NOTE: this database already has live picks of its own; the idle check is skipped");
  }

  // ---- the 6 AM CT maintenance hour: which runs carry a step (no database)
  // Nov 16 is CST (UTC-6), Jul 15 CDT (UTC-5): 6:02 CT is 12:02 / 11:02 UTC.
  const at = (iso: string) => new Date(iso);
  check(
    "maintenance steps: 6:00-6:19 CT one each (0..3), none from 6:20, none at 5:59 or 7:00",
    ["2026-11-16T11:59:00Z", "2026-11-16T12:00:00Z", "2026-11-16T12:04:59Z", "2026-11-16T12:07:00Z", "2026-11-16T12:12:00Z", "2026-11-16T12:17:00Z", "2026-11-16T12:20:00Z", "2026-11-16T12:59:00Z", "2026-11-16T13:00:00Z"].map((s) => maintenanceStep(at(s))),
    [null, 0, 0, 1, 2, 3, null, null, null]
  );
  check("...daylight time: 6:02 CDT is 11:02 UTC (step 0); 12:02 UTC is 7:02 CDT (none)", [maintenanceStep(at("2026-07-15T11:02:00Z")), maintenanceStep(at("2026-07-15T12:02:00Z"))], [0, null]);

  // ---- the maintenance hour, idle: the gate, then that step's one DELETE (2 statements), nothing else
  {
    const MAINT = ["2026-11-16T12:02:00Z", "2026-11-16T12:07:00Z", "2026-11-16T12:12:00Z", "2026-11-16T12:17:00Z"].map(at);
    const runs = [];
    for (const m of MAINT) runs.push(await counted(() => runLiveSnapshots(m, deps)));
    if (runs.every((r) => r.value.liveSports.length === 0 && r.value.gradedSports.length === 0)) {
      check(
        "maintenance hour, idle: 2 statements each (the gate, one DELETE), steps 0..3, nothing written",
        runs.map((r) => [r.statements.length, GATE.test(r.statements[0] ?? ""), DELETE.test(r.statements[1] ?? ""), r.value.maintenance?.step ?? null, r.value.idle, r.value.liveRows]),
        [0, 1, 2, 3].map((step) => [2, true, true, step, true, 0])
      );
      check("...the rollup steps name their slates (today-3, -4, -5), the last is the cleanup", runs.map((r) => r.value.maintenance?.slate ?? null), ["2026-11-13", "2026-11-12", "2026-11-11", null]);
    } else console.log("NOTE: this database has live picks of its own on 2026-11-16; the maintenance-hour idle check is skipped");
  }

  // ---- fixtures
  const A = await makeUser("A"); // mixed slate
  const B = await makeUser("B"); // the same markets as A, other stakes
  const C = await makeUser("C"); // only a final awaiting its grade (had a live row earlier)
  const D = await makeUser("D"); // an MLP pending + graded (had a live row earlier)
  const E = await makeUser("E"); // an EPL pick pending + graded (had a live row earlier)
  const F = await makeUser("F"); // an EPL pick only
  const G = await makeUser("G"); // a 17u graded win and a 10u live pick: both counted at the 5u cap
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
    { betType: "TOTAL", detail: "Over 180.5", line: 180.5, side: null }, // under the line, behind pace (90 at Q3 5:00 projects ~139): losing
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
  await seed(G, [{ status: "WIN", odds: 100, units: 17, teams: FINAL, at: anchor - 2 * H }, { units: 10 }]);
  // C, D and E wrote live rows earlier today (an open live stretch, no final yet).
  for (const u of [C, D, E]) {
    await logged.liveSnapshot.create({ data: { userId: u, slateDate: new Date(slate + "T00:00:00.000Z"), ts: new Date(now.getTime() - H), netCents: 0, winning: 1, losing: 0, tied: 0, pending: 0, awaitingGrade: 0, graded: 1, source: LIVE_SOURCE } });
  }

  // ---- a live run
  {
    const { value, statements } = await run();
    check("live run: 3 statements (gate, key read, INSERT ... SELECT), no maintenance", [statements.length, value.maintenance], [3, null]);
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
    // Losing: the Celtics ML, Under 85.5 (past the line) and Over 180.5 (behind pace, lib/settle.ts livePaceOutcome).
    check("A: the normalization held - Under 85.5 ('85.50') losing, both Lakers MLs (NULL / '' detail) winning", [a[0]?.losing, a[0]?.winning], [3, 3]);
    const b = await ownRows(B);
    check("B: the same markets, its own stakes: its row == its page value", b[0] && rowValue(b[0]), await pageValue(B));
    check("C: only a final awaiting its grade: one row for the step it made", (await ownRows(C)).map((r) => [r.source, r.awaitingGrade]), [[LIVE_SOURCE, 0], [LIVE_SOURCE, 1]]);
    check("...equal to the page's value", rowValue((await ownRows(C))[1]), await pageValue(C));
    check("D: an MLP pending + graded: the final row (the MLP doesn't hold it)", (await ownRows(D)).map((r) => r.source), [LIVE_SOURCE, FINAL_SOURCE]);
    check("...the final row still counts the MLP as pending", (await ownRows(D))[1]?.pending, 1);
    check("E: an EPL pick pending + graded: the final row", (await ownRows(E)).map((r) => r.source), [LIVE_SOURCE, FINAL_SOURCE]);
    check("F: an EPL pick alone: never a row", (await ownRows(F)).length, 0);
    const g = await ownRows(G);
    // 17u win at +100 counts +5u; 10u Lakers ML at -110, winning, counts +5 x 100/110 = +4.55u. Uncapped it would be +26.09u.
    check("G: each pick counts at most 5 units on the stored line (+9.55u, not +26.09u)", g.map((r) => [r.source, r.netCents]), [[LIVE_SOURCE, 955]]);
    check("...equal to the Live tab's capped value", g[0] && rowValue(g[0]), await pageValue(G));
    check("...stored units untouched", (await logged.pick.findMany({ where: { userId: G }, select: { units: true }, orderBy: { units: "asc" } })).map((r) => r.units), [10, 17]);
  }

  // ---- C's last pick graded: its final row; then nothing more for anyone finished
  await logged.pick.update({ where: { id: cIds[1] }, data: { status: "WIN", gradedAt: now } });
  {
    await run();
    const c = await ownRows(C);
    check("C graded: one final row with the official net", [c.map((r) => r.source), c[2]?.netCents], [[LIVE_SOURCE, LIVE_SOURCE, FINAL_SOURCE], await pageValue(C).then((v) => v.netCents)]);
    await run();
    check("the next run: still one final row each for C, D, E (no flat rows all evening)", [(await ownRows(C)).length, (await ownRows(D)).length, (await ownRows(E)).length], [3, 2, 2]);
    check("F: still nothing", (await ownRows(F)).length, 0);
  }

  // ---- a delayed score holds: no row for a user whose last row valued that league
  {
    const before = (await ownRows(A)).length;
    await runLiveSnapshots(now, { getScores: async () => { throw new Error("feed down"); } });
    check("feed down: A (last row had NBA picks winning) gets no row, so its value stands", (await ownRows(A)).length, before);
    await run();
    check("the feed back: A writes again", (await ownRows(A)).length, before + 1);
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

  // ---- the maintenance hour, live: the run's 3 statements, then its step's one DELETE (4 in all)
  // 6:02 CT on 2026-11-16: the slate is Nov 16 (the default day rolled over at 4 AM ET); one pick of M's on
  // a game that started half an hour ago. Every earlier fixture is on the Nov 14 slate, outside the window.
  {
    const maintNow = at("2026-11-16T12:02:00Z");
    const started = maintNow.getTime() - 0.5 * H;
    const morning = [
      { id: PREFIX + "g3", homeTeam: LIVE[0], awayTeam: LIVE[1], status: "live", period: 2, clock: "6:00", commenceTime: new Date(started).toISOString(), scores: [{ name: LIVE[0], score: "30" }, { name: LIVE[1], score: "20" }], segments: [{ home: 20, away: 12 }, { home: 10, away: 8 }], inningHalf: null, inningOrdinal: null, innings: null, fetchedAt: maintNow.toISOString() },
    ] as unknown as ScoreGame[];
    const M = await makeUser("M");
    await seed(M, [{ at: started }]);
    const { value, statements } = await counted(() => runLiveSnapshots(maintNow, { getScores: async (sportKey: string) => (sportKey === "basketball_nba" ? morning : []) }));
    check(
      "maintenance hour, live: 4 statements (gate, key read, INSERT ... SELECT, then step 0's DELETE)",
      [statements.length, GATE.test(statements[0] ?? ""), /SELECT DISTINCT/.test(statements[1] ?? ""), /INSERT INTO live_snapshots/.test(statements[2] ?? ""), DELETE.test(statements[3] ?? ""), value.maintenance?.step ?? null],
      [4, true, true, true, true, 0]
    );
    check("...M's live row on the Nov 16 slate", (await ownRows(M)).map((r) => [r.source, r.slateDate.toISOString().slice(0, 10)]), [[LIVE_SOURCE, "2026-11-16"]]);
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
