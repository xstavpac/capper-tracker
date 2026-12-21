// scoreboardWindowTotalsSelect (scoreboard-fragments.ts) against windowTotalsSelect (capper-list-aggregates.ts), the
// picks-scanning fragment it replaces, on REAL Postgres (local dev DB, or CI's). For every window (TODAY, YESTERDAY,
// LAST_7, LAST_30, LAST_60, ALL) at several `now`s - mid-day, just after an Eastern midnight, exactly on one, and
// across the Nov 1 2026 DST change - and every scope the pages use (per capper, pooled, league, capper ids,
// favorites, per sport, per stake), the two return the same rows: equal counts, units equal to 1e-6.
// Picks are spread every 3h40m over ~70 days, every status, two leagues, MLPs, MAX plays, two stakes, decided picks
// with no gradedAt and zero-odds wins.
// Rows are created under a unique tag; the account delete at the end cascades them away.
// Refuses to run unless DATABASE_URL and DIRECT_URL point at localhost.
// Run: npx tsx src/server/data/scoreboard-window-totals-db-acceptance-test.ts
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_CHIP_SET, SCORECARD_WINDOWS } from "./stats";
import { windowTotalsSelect, windowsCte, type WindowScope } from "./capper-list-aggregates";
import { categoryTilesSelect, weeklyTrendSelect } from "./page-aggregate-fragments";
import {
  scoreboardCategoryTilesSelect,
  scoreboardPostedSinceCappersSelect,
  scoreboardSavantGroupsSelect,
  scoreboardWeeklyTrendSelect,
  scoreboardWindowTotalsSelect,
} from "./scoreboard-fragments";
import { WIN_UNITS } from "./capper-list-aggregates";

const env = process.env as Record<string, string | undefined>;
for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const raw = env[name];
  if (!raw) continue;
  const host = new URL(raw).hostname;
  if (host !== "localhost" && host !== "127.0.0.1") {
    console.error(`REFUSING to run: ${name} is not localhost`);
    process.exit(2);
  }
}

let failures = 0;
let checks = 0;
function fail(label: string, detail: unknown) {
  failures++;
  console.log(`FAIL: ${label}  ${JSON.stringify(detail)}`);
}

const TAG = "sbw" + Date.now().toString(36);
const createdSports: string[] = [];
let userId = "";

async function sportId(name: string): Promise<string> {
  const found = await prisma.sport.findUnique({ where: { name }, select: { id: true } });
  if (found) return found.id;
  const s = await prisma.sport.create({ data: { name }, select: { id: true } });
  createdSports.push(s.id);
  return s.id;
}

type Row = Record<string, unknown>;
const keyOf = (r: Row) => JSON.stringify([r.capperId ?? null, r.window, r.sport ?? null, r.stake ?? null]);

async function compare(label: string, scope: WindowScope, now: Date) {
  const cte = windowsCte(SCORECARD_WINDOWS, now);
  const [oldRows, newRows] = await Promise.all([
    prisma.$queryRaw<Row[]>(Prisma.sql`WITH ${cte} ${windowTotalsSelect(scope)}`),
    prisma.$queryRaw<Row[]>(Prisma.sql`WITH ${cte} ${scoreboardWindowTotalsSelect(scope)}`),
  ]);
  checks++;
  const a = new Map(oldRows.map((r) => [keyOf(r), r]));
  const b = new Map(newRows.map((r) => [keyOf(r), r]));
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (!x || !y) {
      fail(`${label}: row present on one side only`, { key: k, picks: x ?? null, scoreboard: y ?? null });
      continue;
    }
    for (const c of ["nPicks", "wins", "losses", "pushes", "zeroOddsWinFlags"]) {
      if (Number(x[c]) !== Number(y[c])) fail(`${label}: ${c}`, { key: k, picks: x[c], scoreboard: y[c] });
    }
    for (const c of ["unitsWon", "unitsLost", "unitsRisked"]) {
      if (Math.abs(Number(x[c]) - Number(y[c])) > 1e-6) fail(`${label}: ${c}`, { key: k, picks: x[c], scoreboard: y[c] });
    }
  }
}

// League Savant's sv_g as it read picks before the scoreboard (league-savant.ts), the reference for
// scoreboardSavantGroupsSelect. Reads the sv_league and roster CTEs.
function picksSavantGroups(userId: string, lookback: Date, trend: Date): Prisma.Sql {
  const net = Prisma.sql`CASE WHEN p.status = 'WIN' THEN ${WIN_UNITS} WHEN p.status = 'LOSS' THEN -p.units ELSE 0 END`;
  const lb = Prisma.sql`${lookback.toISOString()}::timestamp`;
  const tr = Prisma.sql`${trend.toISOString()}::timestamp`;
  return Prisma.sql`
    SELECT l.league, p."capperId" AS cid,
      (count(*) FILTER (WHERE p.status IN ('WIN', 'LOSS')))::int AS decided, count(*)::int AS picks,
      COALESCE(sum(${net}), 0)::float8 AS units,
      COALESCE(sum(${net}) FILTER (WHERE p."gameTime" >= ${tr}), 0)::float8 AS u30,
      (count(*) FILTER (WHERE p."gameTime" >= ${tr}))::int AS n30
    FROM picks p
    JOIN sv_league l ON l.sid = p."sportId"
    WHERE p."userId" = ${userId} AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p."betType" <> 'MLP'
      AND p."gameTime" >= ${lb} AND p."gameTime" >= l.start
      AND p."capperId" IN (SELECT id FROM roster)
      AND (l.in_season OR NOT EXISTS (SELECT 1 FROM sv_league a WHERE a.in_season))
    GROUP BY l.league, p."capperId"
    HAVING count(*) FILTER (WHERE p.status IN ('WIN', 'LOSS')) >= 1`;
}

// Any two row sets: same keys, equal integer columns, units (and u30) within 1e-6.
async function compareRows(label: string, oldQ: Prisma.Sql, newQ: Prisma.Sql, keyCols: string[]) {
  const [oldRows, newRows] = await Promise.all([prisma.$queryRaw<Row[]>(oldQ), prisma.$queryRaw<Row[]>(newQ)]);
  checks++;
  const k = (r: Row) => JSON.stringify(keyCols.map((c) => r[c] ?? null));
  const a = new Map(oldRows.map((r) => [k(r), r]));
  const b = new Map(newRows.map((r) => [k(r), r]));
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key);
    const y = b.get(key);
    if (!x || !y) {
      fail(`${label}: row present on one side only`, { key, picks: x ?? null, scoreboard: y ?? null });
      continue;
    }
    for (const c of Object.keys(x)) {
      if (keyCols.includes(c)) continue;
      const d = Math.abs(Number(x[c]) - Number(y[c]));
      if (!(d <= (c.startsWith("units") || c === "u30" ? 1e-6 : 0))) fail(`${label}: ${c}`, { key, picks: x[c], scoreboard: y[c] });
    }
  }
}

async function main() {
  const nfl = await sportId("NFL");
  const nba = await sportId("NBA");
  userId = (await prisma.user.create({ data: { supabaseId: TAG, email: TAG + "@example.test" }, select: { id: true } })).id;
  const cappers: string[] = [];
  for (let i = 0; i < 4; i++) {
    cappers.push((await prisma.capper.create({ data: { userId, name: `${TAG} ${i}`, source: "OTHER", isFavorite: i % 2 === 0 }, select: { id: true } })).id);
  }
  const statuses = ["WIN", "LOSS", "WIN", "PUSH", "LOSS", "CANCELLED", "WIN", "PENDING"] as const;
  const start = Date.UTC(2026, 9, 1, 3, 10); // Oct 1 2026, across the Nov 1 DST change
  const rows: Prisma.PickCreateManyInput[] = Array.from({ length: 460 }, (_, i) => {
    const gameTime = new Date(start + i * 220 * 60_000);
    const status = statuses[i % statuses.length];
    return {
      id: `${TAG}-${i}`,
      userId,
      capperId: cappers[i % 4],
      sportId: i % 3 === 0 ? nba : nfl,
      homeTeam: "H",
      awayTeam: "A",
      betType: i % 23 === 0 ? "MLP" : i % 2 ? "SPREAD" : "MONEYLINE",
      // A few zero-odds wins (positive, negative and zero units), whose units flags the scoreboard reads back from picks.
      odds: i === 6 || i === 30 || i === 54 ? 0 : i % 2 ? -105 - (i % 40) : 100 + (i % 250),
      units: i === 30 ? -1 : i === 54 ? 0 : i % 5 === 0 ? 2 : 1.5,
      maxStake: i % 17 === 0,
      gameTime,
      datePosted: new Date(gameTime.getTime() - (i % 4) * 7 * 3600_000),
      status,
      // Every 11th decided pick has no gradedAt: windows other than ALL leave it out, ALL and the weekly cards count it.
      gradedAt: status === "PENDING" || i % 11 === 4 ? null : new Date(gameTime.getTime() + 3 * 3600_000),
      category: i % 3 === 0 ? null : "SPREAD",
    };
  });
  // Picks exactly on window bounds of the first `now` (2026-11-20 18:37Z): its LAST_7 / LAST_30 / LAST_60 starts and
  // the Eastern midnight that starts its TODAY (05:00Z), so an off-by-one at a bound shows.
  const edge0 = Date.UTC(2026, 10, 20, 18, 37);
  [7, 30, 60].forEach((d, j) =>
    rows.push({ ...rows[j * 8 + 1], id: `${TAG}-edge${d}`, gameTime: new Date(edge0 - d * 86400_000), datePosted: new Date(edge0 - d * 86400_000) })
  );
  rows.push({ ...rows[2], id: `${TAG}-edgeMidnight`, gameTime: new Date(Date.UTC(2026, 10, 20, 5, 0)), datePosted: new Date(Date.UTC(2026, 10, 20, 5, 0)) });
  await prisma.pick.createMany({ data: rows });

  const nows = [
    new Date(Date.UTC(2026, 10, 20, 18, 37)), // mid-afternoon Eastern
    new Date(Date.UTC(2026, 10, 21, 5, 2)), // just after Eastern midnight (EST, UTC-5)
    new Date(Date.UTC(2026, 10, 21, 5, 0)), // exactly Eastern midnight
    new Date(Date.UTC(2026, 10, 4, 15, 0)), // LAST_7 reaches back across the DST change
    new Date(Date.UTC(2026, 9, 15, 12, 0)), // inside the data, EDT
    new Date(Date.UTC(2026, 11, 30, 12, 0)), // after the last pick
  ];
  for (const now of nows) {
    const at = now.toISOString();
    await compare(`per capper @${at}`, { userId }, now);
    await compare(`pooled @${at}`, { userId, pooled: true }, now);
    await compare(`league NFL @${at}`, { userId, sportName: "NFL" }, now);
    await compare(`capper ids @${at}`, { userId, capperIds: [cappers[1], cappers[2]] }, now);
    await compare(`favorites pooled @${at}`, { userId, favoritesOnly: true, pooled: true }, now);
    await compare(`one capper by sport @${at}`, { userId, capperIds: [cappers[0]], groupBySport: true }, now);
    await compare(`one capper by stake in NBA @${at}`, { userId, capperIds: [cappers[3]], sportName: "NBA", groupByStake: true }, now);
    const cte = windowsCte(SCORECARD_WINDOWS, now);
    await compareRows(`tiles, dashboard chip set @${at}`,
      Prisma.sql`WITH ${cte} ${categoryTilesSelect({ userId, chipSet: DEFAULT_CHIP_SET })}`,
      Prisma.sql`WITH ${cte} ${scoreboardCategoryTilesSelect({ userId, chipSet: DEFAULT_CHIP_SET })}`, ["window", "category"]);
    await compareRows(`tiles, one capper by sport with units @${at}`,
      Prisma.sql`WITH ${cte} ${categoryTilesSelect({ userId, capperId: cappers[1], groupBySport: true, withUnits: true })}`,
      Prisma.sql`WITH ${cte} ${scoreboardCategoryTilesSelect({ userId, capperId: cappers[1], groupBySport: true, withUnits: true })}`, ["window", "sport", "category"]);
    const weekEdges = Array.from({ length: 9 }, (_, i) => new Date(now.getTime() - (8 - i) * 7 * 86400_000));
    await compareRows(`weekly trend @${at}`,
      weeklyTrendSelect({ userId, start: weekEdges[0], now }),
      scoreboardWeeklyTrendSelect({ userId, weekEdges }), ["kind", "week"]);
  }
  // League Savant's per-league groups: league windows that start on an Eastern midnight, mid-day, before the
  // lookback, and inside the trend's part day; the roster leaving one capper out; one league out of season.
  const svNows = [nows[0], nows[1], nows[3], new Date(Date.UTC(2026, 10, 30, 21, 15))];
  for (const now of svNows) {
    const trend = new Date(now.getTime() - 30 * 86400_000);
    const lookbacks = [new Date(now.getTime() - 400 * 86400_000), new Date(now.getTime() - 45 * 86400_000 - 7 * 3600_000)];
    const starts: [Date, Date][] = [
      [new Date(Date.UTC(2026, 9, 10, 4, 0)), new Date(Date.UTC(2026, 9, 20, 17, 25))], // EDT midnight; mid-day
      [new Date(trend.getTime() + 2 * 3600_000), new Date(Date.UTC(2026, 8, 1, 4, 0))], // just after the trend; before the data
    ];
    for (const lookback of lookbacks) {
      for (const [a, b] of starts) {
        for (const nbaInSeason of [true, false]) {
          const ctes = Prisma.sql`WITH roster AS (SELECT id FROM cappers WHERE "userId" = ${userId} AND id <> ${cappers[2]}),
            sv_league AS (SELECT * FROM (VALUES ('NFL'::text, ${nfl}::text, true, ${a.toISOString()}::timestamp),
                                                ('NBA'::text, ${nba}::text, ${nbaInSeason}, ${b.toISOString()}::timestamp),
                                                ('XFL'::text, NULL::text, false, ${a.toISOString()}::timestamp)) v(league, sid, in_season, start))`;
          await compareRows(`savant groups @${now.toISOString()} lookback ${lookback.toISOString()} starts ${a.toISOString()}/${b.toISOString()} nba ${nbaInSeason}`,
            Prisma.sql`${ctes} ${picksSavantGroups(userId, lookback, trend)}`,
            Prisma.sql`${ctes} SELECT * FROM (${scoreboardSavantGroupsSelect({ userId, lookback, trend })}) g`, ["league", "cid"]);
        }
      }
    }
  }
  // Cappers with a pick posted since an instant: mid-day, an Eastern midnight, on a pick's datePosted, after the data.
  for (const since of [new Date(Date.UTC(2026, 10, 6, 18, 37)), new Date(Date.UTC(2026, 10, 7, 5, 0)), rows[300].datePosted as Date, new Date(Date.UTC(2026, 11, 30))]) {
    await compareRows(`posted since ${since.toISOString()}`,
      Prisma.sql`SELECT DISTINCT p."capperId" FROM picks p WHERE p."userId" = ${userId} AND p."datePosted" >= ${since.toISOString()}::timestamp`,
      Prisma.sql`${scoreboardPostedSinceCappersSelect({ userId, since })}`, ["capperId"]);
  }
  // One capper's only recent pick sits on since's own part day: the picks side alone must find it.
  const lone = await prisma.capper.create({ data: { userId, name: `${TAG} lone`, source: "OTHER" }, select: { id: true } });
  const loneSince = new Date(Date.UTC(2026, 10, 25, 15, 0));
  await prisma.pick.create({ data: { ...rows[1], id: `${TAG}-lone`, capperId: lone.id, datePosted: new Date(loneSince.getTime() + 3600_000) } as Prisma.PickUncheckedCreateInput });
  const loneRows = await prisma.$queryRaw<{ capperId: string }[]>(Prisma.sql`${scoreboardPostedSinceCappersSelect({ userId, since: loneSince })}`);
  checks++;
  if (!loneRows.some((r) => r.capperId === lone.id)) fail("posted since: a pick on since's own day", loneRows);
  console.log(`${checks} comparisons`);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => {});
      await prisma.$executeRaw`DELETE FROM capper_day_records WHERE "userId" = ${userId}`;
    }
    if (createdSports.length) await prisma.sport.deleteMany({ where: { id: { in: createdSports } } });
    await prisma.$disconnect();
    console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
    process.exit(failures ? 1 : 0);
  });
