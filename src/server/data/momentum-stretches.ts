// Admin-only stretch readout under the /picks Momentum card (lib/momentum-stretches.ts does the math).
//
// ONE grouped query: the viewer's Unique Picks net units per settle HOUR over the trailing
// STRETCH_HISTORY_DAYS, so at most 24 x 90 (hour, net) rows come back (about 700 on prod data) and no
// pick row leaves Postgres. The Unique rule is the Today view's (momentum.ts uniqueMomentumEvents) and
// the 7D / 30D query's (momentum-daily.ts): each Pick.uniqueKey is one bet, its most common settled
// result wins (a tie, or a PUSH winner, moves nothing), it moves units by the AVERAGE of its winning
// copies, and it lands at the earliest gradedAt of those copies. The readout always uses this rule,
// whatever the card's All / Unique toggle shows, and ignores the page's capper / sport / result chips.
//
// Cached per user for STRETCH_CACHE_SECONDS with no tag: grading busts the dashboard tag many times a
// day, and an average over weeks doesn't need to move on every grade.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { WIN_UNITS } from "@/server/data/capper-list-aggregates";
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import type { HourlyNet } from "@/lib/momentum-stretches";

export const STRETCH_HISTORY_DAYS = 90;
export const STRETCH_CACHE_SECONDS = 15 * 60;

type Db = Prisma.TransactionClient | typeof prisma;

export async function getUniqueHourlyNet(userId: string, since: Date, db: Db = prisma): Promise<HourlyNet[]> {
  const rows = await db.$queryRaw<{ h: number; net: number }[]>(Prisma.sql`
    WITH by_result AS (
      SELECT
        COALESCE(p."uniqueKey", p.id) AS k,
        p.status,
        count(*)::float8 AS n,
        COALESCE(sum(CASE WHEN p.status = 'WIN' AND p.odds <> 0 THEN ${WIN_UNITS} WHEN p.status = 'LOSS' THEN -p.units ELSE 0 END), 0)::float8 AS s,
        min(p."gradedAt") AS t
      FROM picks p
      WHERE p."userId" = ${userId}
        AND p.status IN ('WIN', 'LOSS', 'PUSH')
        AND p."gradedAt" >= ${since}
      GROUP BY 1, 2
    ), ranked AS (
      SELECT k, status, n, s, t, max(n) OVER (PARTITION BY k) AS top FROM by_result
    ), majority AS (
      SELECT status, s / n AS d, t, count(*) OVER (PARTITION BY k) AS tied FROM ranked WHERE n = top
    )
    SELECT (extract(epoch FROM date_trunc('hour', t)) / 3600)::float8 AS h, sum(d)::float8 AS net
    FROM majority
    WHERE tied = 1 AND status <> 'PUSH' AND d <> 0
    GROUP BY 1
    ORDER BY 1
  `);
  // gradedAt is `timestamp without time zone` holding UTC wall clock (momentum.ts TIME note), so
  // extract(epoch) of it is the real instant.
  return rows.map((r) => ({ t: Math.round(r.h) * 3600000, net: r.net }));
}

export function getUniqueHourlyNetCached(userId: string, now: Date): Promise<HourlyNet[]> {
  // The window start moves with the clock, so it is rounded to the hour the entry was built in; the
  // key stays the same and the TTL decides when it is rebuilt.
  const since = new Date(Math.floor(now.getTime() / 3600000) * 3600000 - STRETCH_HISTORY_DAYS * 86400000);
  return cachedByTag(cacheKeys.momentumStretches(userId), STRETCH_CACHE_SECONDS, () => getUniqueHourlyNet(userId, since));
}
