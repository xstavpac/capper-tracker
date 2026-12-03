-- My Parlays: when a sent parlay became Settled. Additive (a nullable column), then a backfill of the parlays
-- already Settled - the same predicate as server/data/sent-parlay-settle.ts stampSettledSql, at now():
--   Settled = a LOSS leg, or no leg pending / not graded yet, or every leg's game started 6 h+ ago.
--   settledAt = LEAST(now, last leg's start + 6 h).

-- AlterTable
ALTER TABLE "sent_parlays" ADD COLUMN "settledAt" TIMESTAMP(3);

-- Backfill
UPDATE sent_parlays sp
SET "settledAt" = LEAST((now() AT TIME ZONE 'UTC'), agg.last_game + make_interval(hours => 6))
FROM (
  SELECT l."sentParlayId" AS id,
         MAX(l."gameTime") AS last_game,
         BOOL_OR(eff.s = 'LOSS') AS has_loss,
         BOOL_OR(eff.s IN ('PENDING', 'NOT_GRADED')) AS has_open
  FROM sent_parlay_legs l
  JOIN sent_parlays o ON o.id = l."sentParlayId" AND o."settledAt" IS NULL
  LEFT JOIN picks p ON p.id = l."pickId"
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN l."pickId" IS NOT NULL AND NOT l."lineAdjusted" THEN COALESCE(p.status::text, 'NOT_GRADED')
      WHEN l.status = 'PENDING' THEN 'NOT_GRADED'
      ELSE l.status::text
    END AS s
  ) eff
  GROUP BY l."sentParlayId"
) agg
WHERE sp.id = agg.id
  AND sp."settledAt" IS NULL
  AND (agg.has_loss OR NOT agg.has_open OR agg.last_game < (now() AT TIME ZONE 'UTC') - make_interval(hours => 6));
