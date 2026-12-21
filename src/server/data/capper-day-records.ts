// The daily scoreboard (capper_day_records, docs/capper-day-records.md): the database keeps it up to date by itself
// (two triggers on picks). This file holds the one recount of it from the picks - the same per-pick values as the
// trigger function capper_day_records_apply - and the drift check built on it. Nothing on a page reads the scoreboard
// yet; the nightly check and the side-by-side comparison use this.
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
  const keyCols = q(SCOREBOARD_KEY);
  const counters = q(SCOREBOARD_COUNTERS);
  const zero = Prisma.raw(SCOREBOARD_COUNTERS.map((c) => `"${c}" = 0`).join(" AND "));
  const userFilter = scope.userId ? Prisma.sql`WHERE "userId" = ${scope.userId}` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ count: number; keys: Record<string, unknown>[] | null }[]>`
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
  return { count: rows[0]?.count ?? 0, keys: rows[0]?.keys ?? [] };
}
