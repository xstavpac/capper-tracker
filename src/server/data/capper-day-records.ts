// The daily scoreboard (capper_day_records, docs/capper-day-records.md): the database keeps it up to date by itself
// (two triggers on picks). This file holds the one recount of it from the picks - the same per-pick values as the
// trigger function capper_day_records_apply - the drift check built on it, and the nightly check-and-repair
// (/api/cron/scoreboard-check).
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const SCOREBOARD_KEY = ["userId", "day", "capperId", "sportId", "category", "propMarket", "betType", "period", "stake", "isMax"] as const;
export const SCOREBOARD_COUNTERS = [
  "picks", "graded", "wins", "losses", "pushes", "unitsWon", "unitsLost", "unitsRisked", "zeroOddsWins",
  "pricedWins", "pricedLosses", "breakEvenSum",
  "postedPicks", "postedWins", "postedLosses", "postedPushes", "postedUnitsWon", "postedUnitsLost",
] as const;

const q = (cols: readonly string[]) => Prisma.raw(cols.map((c) => `"${c}"`).join(", "));

// What capper_day_records should hold, recounted from picks: one row per scoreboard key (all counters, in table column
// order). `userId` limits it to one account. Reads every pick of that scope once.
export function scoreboardRecountSelect(scope: { userId?: string } = {}): Prisma.Sql {
  const where = scope.userId ? Prisma.sql`WHERE p."userId" = ${scope.userId}` : Prisma.empty;
  return Prisma.sql`
    WITH v AS (
      SELECT p."userId", p."capperId", p."sportId", COALESCE(p.category, '') AS category, COALESCE(p."propMarket"::text, '') AS "propMarket",
        p."betType", p.period, round(p.units::numeric, 2) AS stake, p."maxStake" AS "isMax",
        (p."gameTime"   AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date AS gday,
        (p."datePosted" AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date AS pday,
        (p."gradedAt" IS NOT NULL)::int AS graded,
        (p.status = 'WIN')::int AS w, (p.status = 'LOSS')::int AS l, (p.status = 'PUSH')::int AS pu,
        CASE WHEN p.status = 'WIN' AND p.odds <> 0 THEN round((p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100 ELSE 100 / abs(p.odds)::float8 END))::numeric, 9) ELSE 0 END AS won,
        CASE WHEN p.status = 'LOSS' THEN round(p.units::numeric, 9) ELSE 0 END AS lost,
        CASE WHEN p.status IN ('WIN','LOSS','PUSH') THEN round(p.units::numeric, 9) ELSE 0 END AS risk,
        (p.status = 'WIN' AND p.odds = 0)::int AS zw,
        CASE WHEN p.status IN ('WIN','LOSS') THEN CASE WHEN p."oddsSource"::text = 'DEFAULTED' OR abs(p.odds) < 100 THEN NULL
           WHEN p."oddsSource" IS NOT NULL OR p.odds <> -110 OR p."betType"::text IN ('SPREAD', 'TOTAL')
             THEN round(CASE WHEN p.odds > 0 THEN 100.0 / (p.odds + 100) ELSE (-p.odds)::numeric / (-p.odds + 100) END, 9)
           ELSE NULL END END AS be,
        p.status
      FROM picks p
      ${where}
    ),
    s AS (
      SELECT "userId","capperId",gday AS day,"sportId",category,"propMarket","betType",period,stake,"isMax",
        1 AS n, graded, w, l, pu, won, lost, risk, zw,
        (be IS NOT NULL AND status = 'WIN')::int AS bw, (be IS NOT NULL AND status = 'LOSS')::int AS bl, COALESCE(be, 0) AS bes,
        0 AS pn, 0 AS pw, 0 AS pl, 0 AS ppu, 0::numeric AS pwon, 0::numeric AS plost
      FROM v
      UNION ALL
      SELECT "userId","capperId",pday,"sportId",category,"propMarket","betType",period,stake,"isMax",
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, w, l, pu, won, lost
      FROM v
    )
    SELECT "userId","capperId",day,"sportId",category,"propMarket","betType",period,stake,"isMax",
      sum(n)::int AS picks, sum(graded)::int AS graded, sum(w)::int AS wins, sum(l)::int AS losses, sum(pu)::int AS pushes,
      sum(won) AS "unitsWon", sum(lost) AS "unitsLost", sum(risk) AS "unitsRisked", sum(zw)::int AS "zeroOddsWins",
      sum(bw)::int AS "pricedWins", sum(bl)::int AS "pricedLosses", sum(bes) AS "breakEvenSum",
      sum(pn)::int AS "postedPicks", sum(pw)::int AS "postedWins", sum(pl)::int AS "postedLosses", sum(ppu)::int AS "postedPushes",
      sum(pwon) AS "postedUnitsWon", sum(plost) AS "postedUnitsLost"
    FROM s
    GROUP BY 1,2,3,4,5,6,7,8,9,10
  `;
}

// Keys whose stored row differs from the recount (a missing row, an extra non-zero row, or any counter off). A stored
// row whose counters are all 0 is the same as no row. Returns at most `limit` keys and the total count; numbers only
// (no pick data), so it is cheap to send.
export async function findScoreboardDrift(scope: { userId?: string; limit?: number } = {}): Promise<{ count: number; keys: Record<string, unknown>[] }> {
  return driftFromRows(await prisma.$queryRaw<DriftRow[]>(scoreboardDriftSelect(scope)));
}

type DriftRow = { count: number; keys: Record<string, unknown>[] | null };
const driftFromRows = (rows: DriftRow[]) => ({ count: rows[0]?.count ?? 0, keys: rows[0]?.keys ?? [] });

function scoreboardDriftSelect(scope: { userId?: string; limit?: number }): Prisma.Sql {
  const keyCols = q(SCOREBOARD_KEY);
  const counters = q(SCOREBOARD_COUNTERS);
  const zero = Prisma.raw(SCOREBOARD_COUNTERS.map((c) => `"${c}" = 0`).join(" AND "));
  const userFilter = scope.userId ? Prisma.sql`WHERE "userId" = ${scope.userId}` : Prisma.empty;
  return Prisma.sql`
    WITH e AS (${scoreboardRecountSelect({ userId: scope.userId })}),
    a AS (SELECT ${keyCols}, ${counters} FROM capper_day_records ${userFilter}),
    a_nz AS (SELECT * FROM a WHERE NOT (${zero})),
    d AS (
      (SELECT ${keyCols}, ${counters} FROM e EXCEPT SELECT ${keyCols}, ${counters} FROM a_nz)
      UNION
      (SELECT ${keyCols}, ${counters} FROM a_nz EXCEPT SELECT ${keyCols}, ${counters} FROM e)
    )
    SELECT (SELECT count(*) FROM (SELECT DISTINCT ${keyCols} FROM d) k)::int AS count,
           (SELECT jsonb_agg(to_jsonb(k)) FROM (SELECT DISTINCT ${keyCols} FROM d LIMIT ${scope.limit ?? 20}) k) AS keys
  `;
}

export type ScoreboardCheckResult = {
  ok: boolean; // false when any drift was found (repaired or not): something wrote picks without the triggers
  driftKeys: number;
  sampleKeys: Record<string, unknown>[];
  rowsRepaired: number; // rows inserted or updated to match the recount
  rowsDeleted: number; // stored rows the recount has no row for (extras and all-zero rows)
  zeroRowsRemoved: number; // all-zero rows cleared when there was no drift
};

// The nightly check (/api/cron/scoreboard-check). First a read-only drift check, no lock. Most nights it finds none,
// and the run only clears all-zero rows (a pick that moved to another day, or was deleted, leaves its old row at 0).
// That DELETE needs no lock: a trigger that adds to such a row meanwhile makes it non-zero, and Postgres re-checks the
// row before deleting it.
// When there is drift, the repair runs in one transaction holding a SHARE lock on picks, so no pick write lands between
// the recount and the fix (writers wait a few seconds, at 3:30 am Eastern): every stored row is set to the recount,
// rows the recount lacks are deleted. Reads only numbers; nothing of a pick leaves the database.
// When season archiving comes (docs/capper-day-records.md), archived days have no picks left to recount, so this must
// then skip them, or it would delete their rows.
export async function checkAndRepairScoreboard(): Promise<ScoreboardCheckResult> {
  // Batch transactions (one round trip each, as db-health.ts runs its SET LOCAL), not interactive ones.
  const [, driftRows] = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL work_mem = '64MB'`,
    prisma.$queryRaw<DriftRow[]>(scoreboardDriftSelect({})),
  ]);
  const drift = driftFromRows(driftRows);
  const zero = Prisma.raw(SCOREBOARD_COUNTERS.map((c) => `"${c}" = 0`).join(" AND "));

  if (drift.count === 0) {
    const zeroRowsRemoved = await prisma.$executeRaw`DELETE FROM capper_day_records WHERE ${zero}`;
    return { ok: true, driftKeys: 0, sampleKeys: [], rowsRepaired: 0, rowsDeleted: 0, zeroRowsRemoved };
  }

  const keyCols = q(SCOREBOARD_KEY);
  const counters = q(SCOREBOARD_COUNTERS);
  const keyMatch = Prisma.raw(SCOREBOARD_KEY.map((k) => `c."${k}" = e."${k}"`).join(" AND "));
  const setAll = Prisma.raw(SCOREBOARD_COUNTERS.map((c) => `"${c}" = EXCLUDED."${c}"`).join(", "));
  const differs = Prisma.raw(`(${SCOREBOARD_COUNTERS.map((c) => `c."${c}"`).join(", ")}) IS DISTINCT FROM (${SCOREBOARD_COUNTERS.map((c) => `EXCLUDED."${c}"`).join(", ")})`);
  const results = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL lock_timeout = '10s'`,
    prisma.$executeRaw`SET LOCAL work_mem = '64MB'`,
    prisma.$executeRaw`LOCK TABLE picks IN SHARE MODE`,
    prisma.$executeRaw`CREATE TEMP TABLE scoreboard_recount ON COMMIT DROP AS ${scoreboardRecountSelect()}`,
    prisma.$executeRaw`DELETE FROM capper_day_records c WHERE NOT EXISTS (SELECT 1 FROM scoreboard_recount e WHERE ${keyMatch})`,
    prisma.$executeRaw`
      INSERT INTO capper_day_records AS c (${keyCols}, ${counters})
      SELECT ${keyCols}, ${counters} FROM scoreboard_recount
      ON CONFLICT (${keyCols}) DO UPDATE SET ${setAll} WHERE ${differs}`,
  ]);
  return { ok: false, driftKeys: drift.count, sampleKeys: drift.keys.slice(0, 5), rowsRepaired: results[5], rowsDeleted: results[4], zeroRowsRemoved: 0 };
}
