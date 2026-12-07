// Manual benchmark for the live-snapshots cron (server/data/live-snapshot-cron.ts) at 10,000 users.
// NOT a test, and never run against a shared database: it refuses unless DATABASE_URL is
// localhost/bv_livesnap_bench - a throwaway database created for the run and dropped after it.
//
// Seeds 10,000 users (4,000 with picks on tonight's slate, 8 each on average), 300,000 graded
// picks of history, a full evening slate across NBA / NHL / NCAAB / NFL (live, final and later
// games, ~70 markets each, props included) plus MLP and EPL picks, and synthetic score feeds. Then:
//   1. an idle run (9 AM ET: nothing started)       -> gate time, egress
//   2. five live runs at 8 PM ET                    -> per-phase ms, distinct keys, key-read wire bytes, rows
//   3. 30 days of snapshot history at 72 rows / active user / day -> rows and size, the daily rollup's time,
//      and the size once every slate past the 3-day window is rolled up
//   4. a 3-day chart read for one user              -> ms and payload bytes
// Run (only after creating + migrating bv_livesnap_bench):
//   DATABASE_URL=postgresql://.../bv_livesnap_bench node --require ./scripts/server-only-stub.cjs --import tsx scripts/bench-live-snapshots.ts
import { PrismaClient, type Prisma } from "@prisma/client";
import type { ScoreGame } from "@/server/data/odds";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/none");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/bv_livesnap_bench") {
  console.error("REFUSED: DATABASE_URL must be localhost/bv_livesnap_bench (got " + url.hostname + url.pathname + ")");
  process.exit(1);
}
const prisma = new PrismaClient();
(globalThis as unknown as { prisma: PrismaClient }).prisma = prisma;

const H = 3600_000;
const USERS = 10_000;
const ACTIVE = 4_000;
const HISTORY_PICKS = 300_000;

let rnd = 987654321;
const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
const pickOne = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
// Zipf-ish: a few popular markets, a long tail.
const zipf = (n: number) => Math.min(n - 1, Math.floor(Math.pow(rand(), 2.2) * n));

async function main() {
  const { easternDateRange, easternDefaultDayKey, addDaysToDateKey } = await import("@/lib/dates");
  const { runLiveSnapshots, maintainLiveSnapshots, rollupLiveSnapshots, MAINTENANCE_STEPS } = await import("@/server/data/live-snapshot-cron");
  const { readLiveSnapshotRange } = await import("@/server/data/live-snapshots");

  const slate = easternDefaultDayKey(new Date());
  const { start: slateStart } = easternDateRange(slate, slate);
  const NOW = new Date(slateStart.getTime() + 20 * H); // 8 PM ET
  const IDLE = new Date(slateStart.getTime() + 9 * H); // 9 AM ET
  const T = NOW.getTime();
  console.log("slate", slate, "live run at", NOW.toISOString());

  // ---- sports
  const sportIds: Record<string, string> = {};
  for (const name of ["NBA", "NHL", "NCAAB", "NFL", "EPL"]) {
    sportIds[name] = (await prisma.sport.upsert({ where: { name }, create: { name }, update: {}, select: { id: true } })).id;
  }

  // ---- users + cappers
  let t0 = Date.now();
  const userIds = Array.from({ length: USERS }, (_, i) => "bench-u" + String(i).padStart(5, "0"));
  for (let i = 0; i < USERS; i += 5000) {
    const chunk = userIds.slice(i, i + 5000);
    await prisma.user.createMany({ data: chunk.map((id) => ({ id, supabaseId: id + "-sb", email: id + "@bench.invalid" })) });
    await prisma.capper.createMany({ data: chunk.map((id) => ({ id: id + "-c", userId: id, name: "c", source: "OTHER" as const })) });
  }
  console.log("users + cappers", Date.now() - t0, "ms");

  // ---- games + feeds
  type Game = { sport: string; key: string; home: string; away: string; start: number; status: ScoreGame["status"]; hs: number; as: number; period: number | null };
  const games: Game[] = [];
  const addGames = (sport: string, key: string, n: number, start: number, status: ScoreGame["status"], period: number | null) => {
    for (let i = 0; i < n; i++) {
      const hs = status === "preview" ? 0 : 20 + Math.floor(rand() * 80);
      const as = status === "preview" ? 0 : 20 + Math.floor(rand() * 80);
      games.push({ sport, key, home: `${sport} Home ${games.length}`, away: `${sport} Away ${games.length}`, start: start + i * 5 * 60_000, status, hs, as, period });
    }
  };
  addGames("NFL", "americanfootball_nfl", 8, T - 7 * H, "final", null);
  addGames("NFL", "americanfootball_nfl", 4, T - 3.7 * H, "final", null);
  addGames("NFL", "americanfootball_nfl", 1, T - 0.6 * H, "live", 2);
  addGames("NBA", "basketball_nba", 4, T - 2.5 * H, "final", null);
  addGames("NBA", "basketball_nba", 8, T - 1 * H, "live", 3);
  addGames("NBA", "basketball_nba", 4, T + 1.5 * H, "preview", null);
  addGames("NHL", "icehockey_nhl", 3, T - 3 * H, "final", null);
  addGames("NHL", "icehockey_nhl", 7, T - 0.8 * H, "live", 2);
  addGames("NCAAB", "basketball_ncaab", 15, T - 4 * H, "final", null);
  addGames("NCAAB", "basketball_ncaab", 20, T - 0.9 * H, "live", 2);
  addGames("NCAAB", "basketball_ncaab", 10, T + 1 * H, "preview", null);
  const feeds: Record<string, ScoreGame[]> = {};
  for (const g of games) {
    (feeds[g.key] ??= []).push({
      id: "bench-" + g.home,
      homeTeam: g.home,
      awayTeam: g.away,
      status: g.status,
      scores: g.status === "preview" ? null : [{ name: g.home, score: String(g.hs) }, { name: g.away, score: String(g.as) }],
      commenceTime: new Date(g.start).toISOString(),
      inningHalf: null,
      inningOrdinal: null,
      innings: null,
      period: g.period,
      clock: g.status === "live" ? "6:00" : undefined,
      segments: g.status === "preview" ? undefined : [{ home: Math.floor(g.hs / 2), away: Math.floor(g.as / 2) }, { home: g.hs - Math.floor(g.hs / 2), away: g.as - Math.floor(g.as / 2) }],
      fetchedAt: NOW.toISOString(),
    } as unknown as ScoreGame);
  }

  // ---- markets per game (~70): ML, 7 spread lines, 9 total lines, 1H ML + spreads, Q1 spreads, 25 props
  type Market = { betType: "MONEYLINE" | "SPREAD" | "TOTAL" | "PLAYER_PROP"; period: "FULL_GAME" | "FIRST_HALF" | "FIRST_QUARTER"; line: number | null; side: "HOME" | "AWAY" | null; detail: string };
  const marketsOf = (g: Game): Market[] => {
    const nick = (t: string) => t;
    const m: Market[] = [];
    for (const side of ["HOME", "AWAY"] as const) {
      const team = side === "HOME" ? g.home : g.away;
      m.push({ betType: "MONEYLINE", period: "FULL_GAME", line: null, side, detail: nick(team) + " ML" });
      for (const d of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) {
        const line = (side === "HOME" ? -4.5 : 4.5) + d;
        m.push({ betType: "SPREAD", period: "FULL_GAME", line, side, detail: nick(team) + " " + (line > 0 ? "+" : "") + line });
      }
      m.push({ betType: "MONEYLINE", period: "FIRST_HALF", line: null, side, detail: nick(team) + " 1H ML" });
      for (const line of side === "HOME" ? [-2.5, -2, -1.5] : [2.5, 2, 1.5]) m.push({ betType: "SPREAD", period: "FIRST_HALF", line, side, detail: nick(team) + " 1H " + (line > 0 ? "+" : "") + line });
      if (g.sport !== "NHL" && g.sport !== "NCAAB") for (const line of side === "HOME" ? [-1.5, -0.5] : [1.5, 0.5]) m.push({ betType: "SPREAD", period: "FIRST_QUARTER", line, side, detail: nick(team) + " 1Q " + (line > 0 ? "+" : "") + line });
    }
    const base = g.sport === "NHL" ? 6 : g.sport === "NFL" ? 44 : 150;
    for (const d of [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2]) {
      for (const ou of ["Over", "Under"]) m.push({ betType: "TOTAL", period: "FULL_GAME", line: base + d + 0.5, side: null, detail: ou + " " + (base + d + 0.5) });
    }
    for (let p = 0; p < 25; p++) m.push({ betType: "PLAYER_PROP", period: "FULL_GAME", line: 10.5 + p, side: null, detail: `Player ${g.home.split(" ").pop()}-${p} Over ${10.5 + p} Points` });
    return m;
  };
  const gameMarkets = games.map((g) => ({ g, markets: marketsOf(g) }));
  console.log("games", games.length, "possible markets", gameMarkets.reduce((s, x) => s + x.markets.length, 0));

  // ---- today's picks: 4,000 active users, 4-12 picks each, popular games and markets first
  t0 = Date.now();
  const todays: Prisma.PickCreateManyInput[] = [];
  const odds = () => (rand() < 0.6 ? -Math.round(105 + rand() * 145) : Math.round(100 + rand() * 150));
  for (let u = 0; u < ACTIVE; u++) {
    const userId = userIds[u];
    const n = 4 + Math.floor(rand() * 9);
    for (let k = 0; k < n; k++) {
      if (rand() < 0.02) {
        todays.push({ userId, capperId: userId + "-c", sportId: sportIds.NBA, homeTeam: games[5].home, awayTeam: games[5].away, betType: "MLP", betDetail: "3-leg MLP", odds: 600, units: 1, gameTime: new Date(T - H), status: "PENDING" });
        continue;
      }
      if (rand() < 0.02) {
        todays.push({ userId, capperId: userId + "-c", sportId: sportIds.EPL, homeTeam: "Arsenal", awayTeam: "Chelsea", betType: "MONEYLINE", betDetail: "Arsenal ML", pickedSide: "HOME", odds: 120, units: 1, gameTime: new Date(T - 5 * H), status: "PENDING" });
        continue;
      }
      const { g, markets } = gameMarkets[zipf(gameMarkets.length)];
      const m = markets[zipf(markets.length)];
      const final = g.status === "final";
      const graded = final && rand() < 0.7;
      todays.push({
        userId,
        capperId: userId + "-c",
        sportId: sportIds[g.sport],
        homeTeam: g.home,
        awayTeam: g.away,
        betType: m.betType,
        betDetail: m.detail,
        period: m.period,
        line: m.line,
        pickedSide: m.side,
        odds: odds(),
        units: Math.round((0.5 + rand() * 2.5) * 100) / 100,
        gameTime: new Date(g.start),
        status: graded ? (rand() < 0.5 ? "WIN" : "LOSS") : "PENDING",
        gradedAt: graded ? new Date(T - (rand() < 0.1 ? 0.2 : 1.5) * H) : null,
      });
    }
  }
  for (let i = 0; i < todays.length; i += 10_000) await prisma.pick.createMany({ data: todays.slice(i, i + 10_000) });
  console.log("today's picks", todays.length, Date.now() - t0, "ms");

  // ---- history: 300k graded picks over the 60 days before
  t0 = Date.now();
  const hist: Prisma.PickCreateManyInput[] = [];
  const sportsList = ["NBA", "NHL", "NCAAB", "NFL"];
  for (let i = 0; i < HISTORY_PICKS; i++) {
    const userId = userIds[Math.floor(rand() * USERS)];
    const day = 1 + Math.floor(rand() * 60);
    hist.push({ userId, capperId: userId + "-c", sportId: sportIds[pickOne(sportsList)], homeTeam: "Hist Home " + (i % 300), awayTeam: "Hist Away " + (i % 300), betType: "MONEYLINE", betDetail: "ML", pickedSide: "HOME", odds: odds(), units: 1, gameTime: new Date(T - day * 24 * H), status: rand() < 0.5 ? "WIN" : "LOSS", gradedAt: new Date(T - day * 24 * H + 3 * H) });
    if (hist.length === 10_000) {
      await prisma.pick.createMany({ data: hist.splice(0) });
    }
  }
  if (hist.length) await prisma.pick.createMany({ data: hist.splice(0) });
  await prisma.$executeRawUnsafe("ANALYZE picks");
  console.log("history picks", HISTORY_PICKS, Date.now() - t0, "ms");

  const deps = { getScores: async (k: string) => feeds[k] ?? [] };

  // ---- 1. idle
  for (let i = 0; i < 3; i++) {
    const s = await runLiveSnapshots(IDLE, deps);
    console.log("IDLE", JSON.stringify({ idle: s.idle, gateMs: s.ms.gate, totalMs: s.ms.total, liveSports: s.liveSports, gradedSports: s.gradedSports }));
  }

  // ---- 2. live runs
  const live: Awaited<ReturnType<typeof runLiveSnapshots>>[] = [];
  for (let i = 0; i < 5; i++) {
    const s = await runLiveSnapshots(new Date(T + i * 5 * 60_000), deps);
    live.push(s);
    console.log("LIVE", JSON.stringify({ ms: s.ms, keyGames: s.keyGames, keys: s.keys, keyBytesJson: s.keyBytes, codes: s.codes, users: s.users, liveRows: s.liveRows, finalRows: s.finalRows }));
  }
  // The key read's wire bytes, measured on its own result: per row a DataRow header (7 B) + 6 column
  // lengths (4 B each) + the values (int8, two texts, float8, int4 or NULL, the JSON text).
  {
    const { readBetKeys, keyWindow } = await import("@/server/data/live-snapshot-cron");
    const { start, end } = easternDateRange(slate, slate);
    const sportRows = await prisma.sport.findMany({ where: { name: { in: ["NBA", "NHL", "NCAAB", "NFL"] } }, select: { id: true, name: true } });
    const keyOf: Record<string, string> = { NBA: "basketball_nba", NHL: "icehockey_nhl", NCAAB: "basketball_ncaab", NFL: "americanfootball_nfl" };
    const windows = sportRows.flatMap((s) => {
      const w = keyWindow(feeds[keyOf[s.name]] ?? [], NOW, start, end);
      return w ? [{ sportId: s.id, ...w }] : [];
    });
    const rows = await prisma.$queryRawUnsafe<{ bytes: number; n: number }[]>(
      `SELECT sum(31 + 8 + octet_length(h) + octet_length(a) + 8 + CASE WHEN n IS NULL THEN 0 ELSE 4 END + octet_length(m::text))::int AS bytes, count(*)::int AS n FROM (
        SELECT k.s, k.h, k.a, k.n, json_agg(json_build_array(k.b, k.per, k.l, k.side, k.d)) AS m FROM (
          SELECT DISTINCT w.i AS s, p."homeTeam" AS h, p."awayTeam" AS a, p."gameTime" AS gt, p."gameNumber" AS n, p."betType"::text AS b, p.period::text AS per, p.line AS l, p."pickedSide"::text AS side, p."betDetail" AS d
          FROM unnest($1::text[], $2::float8[], $3::float8[]) WITH ORDINALITY AS w(sid, lo, hi, i)
          JOIN picks p ON p."sportId" = w.sid AND p.status = 'PENDING' AND p."betType" <> 'MLP'
            AND p."gameTime" >= to_timestamp(w.lo / 1000) AT TIME ZONE 'UTC' AND p."gameTime" <= to_timestamp(w.hi / 1000) AT TIME ZONE 'UTC') k
        GROUP BY k.s, k.h, k.a, k.gt, k.n) x`,
      windows.map((w) => w.sportId),
      windows.map((w) => w.lo),
      windows.map((w) => w.hi)
    );
    const r = await readBetKeys(windows);
    console.log("KEY_WIRE", JSON.stringify({ rows: rows[0].n, wireBytes: rows[0].bytes, keys: r.keys.length, bytesPerKey: Math.round(rows[0].bytes / Math.max(1, r.keys.length)) }));
  }
  const sizeOf = async () => (await prisma.$queryRawUnsafe<{ rows: number; total: string; totalBytes: number; heap: string; idx: string }[]>(`SELECT (SELECT count(*) FROM live_snapshots)::int AS rows, pg_size_pretty(pg_total_relation_size('live_snapshots')) AS total, pg_total_relation_size('live_snapshots')::float8 AS "totalBytes", pg_size_pretty(pg_relation_size('live_snapshots')) AS heap, pg_size_pretty(pg_indexes_size('live_snapshots')) AS idx`))[0];
  await prisma.$executeRawUnsafe("VACUUM ANALYZE live_snapshots");
  console.log("AFTER 5 LIVE RUNS (full scale)", JSON.stringify(await sizeOf()));

  // ---- 3. 30 days of history at 72 rows per user per day (+ a final row), for HISTORY_USERS users -
  // 1/10 of the 4,000 active users (the full 8.8M-row insert ran the benchmark machine out of memory).
  // Sizes and rollup times scale linearly with rows: the report multiplies them by ACTIVE / HISTORY_USERS.
  // One INSERT per slate, not one giant one.
  const HISTORY_USERS = 400;
  t0 = Date.now();
  for (let k = 30; k >= 1; k--) {
    const day = addDaysToDateKey(slate, -k);
    await prisma.$executeRawUnsafe(`
      INSERT INTO live_snapshots ("userId", "slateDate", ts, "netCents", winning, losing, tied, pending, "awaitingGrade", graded, "bySport", source)
      SELECT u.id, '${day}'::date, '${day}'::timestamp + interval '17 hours' + make_interval(mins => 5 * i), (random() * 2000 - 1000)::int, 2, 1, 0, 3, 1, 4,
        jsonb_build_object('v', 1, 's', jsonb_build_object('NBA', jsonb_build_array(-125, 1, 1, 0, 2, 1, 3), 'NHL', jsonb_build_array(80, 1, 0, 0, 1, 0, 1))),
        CASE WHEN i = 72 THEN 4 ELSE 1 END
      FROM (SELECT id FROM users WHERE id LIKE 'bench-u%' ORDER BY id LIMIT ${HISTORY_USERS}) u, generate_series(0, 72) i`);
  }
  await prisma.$executeRawUnsafe("ANALYZE live_snapshots");
  console.log("HISTORY scale factor (x to 10k users)", ACTIVE / HISTORY_USERS);
  console.log("HISTORY seeded", Date.now() - t0, "ms", JSON.stringify(await sizeOf()));

  // The daily job as it runs in steady state: rollup of today-5..today-3 (one new slate to reduce) + the 30-day delete.
  // Here all three slates of the window are unreduced, so this is the catch-up worst case.
  // One step per cron run: each step's time is that run's maintenance cost (all three slates unreduced: worst case).
  for (let step = 0; step < MAINTENANCE_STEPS; step++) {
    t0 = Date.now();
    const m = await maintainLiveSnapshots(NOW, step);
    console.log("MAINTENANCE step", step, Date.now() - t0, "ms", JSON.stringify(m));
  }
  // Steady state: every slate past the 3-day window reduced.
  t0 = Date.now();
  let more = 0;
  for (let k = 6; k <= 30; k++) more += await rollupLiveSnapshots(addDaysToDateKey(slate, -k));
  console.log("rolled up the rest", more, Date.now() - t0, "ms");
  await prisma.$executeRawUnsafe("VACUUM FULL live_snapshots");
  console.log("STEADY (after rollup, VACUUM FULL)", JSON.stringify(await sizeOf()));

  // ---- 4. 3-day chart read
  for (let i = 0; i < 3; i++) {
    t0 = Date.now();
    const slates = await readLiveSnapshotRange(userIds[0] + "-sb", addDaysToDateKey(slate, -2), slate);
    console.log("CHART_READ", Date.now() - t0, "ms", "slates", slates.length, "points", slates.reduce((s, x) => s + x.rows.length, 0), "payloadBytes", JSON.stringify({ slates }).length);
  }
  console.log("median live run ms", JSON.stringify(live.map((s) => s.ms.total).sort((a, b) => a - b)[2]));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
