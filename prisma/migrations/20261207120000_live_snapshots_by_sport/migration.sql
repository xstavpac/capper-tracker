-- live_snapshots: per-sport split + a slate index for the daily rollup / cleanup (2026-12-07).
-- Additive only: the column is nullable (old rows keep NULL), and nothing drops or rewrites a row.

-- One user's snapshot by sport: {"v":1,"s":{"NBA":[netCents,winning,losing,tied,pending,awaitingGrade,graded],...}}
-- (lib/live-snapshot-by-sport.ts owns the array order and the version).
ALTER TABLE "live_snapshots" ADD COLUMN "bySport" JSONB;

-- source gains 4 (the cron's one final row per finished slate); no constraint ever listed the values.

-- BRIN on slateDate: rows arrive in slate order, so a few KB of index lets the daily rollup
-- (slates today-5..today-3) and the 30-day DELETE read only the slates they touch.
CREATE INDEX "live_snapshots_slateDate_idx" ON "live_snapshots" USING BRIN ("slateDate");
