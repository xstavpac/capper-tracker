-- /picks Momentum Live line: one row per moment per user, current slate only.
-- Throwaway rows: the grade-picks cron deletes every slate before today's at its
-- first run at or after 6:00 AM America/Chicago. Additive only.

-- CreateTable
CREATE TABLE "live_snapshots" (
    "id" BIGSERIAL NOT NULL,
    "userId" TEXT NOT NULL,
    "slateDate" DATE NOT NULL,
    "ts" TIMESTAMPTZ(3) NOT NULL,
    "netCents" INTEGER NOT NULL,
    "winning" SMALLINT NOT NULL,
    "losing" SMALLINT NOT NULL,
    "tied" SMALLINT NOT NULL,
    "pending" SMALLINT NOT NULL,
    "awaitingGrade" SMALLINT NOT NULL,
    "graded" SMALLINT NOT NULL,
    "source" SMALLINT NOT NULL,

    CONSTRAINT "live_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_snapshots_userId_slateDate_ts_idx" ON "live_snapshots"("userId", "slateDate", "ts");

-- AddForeignKey
ALTER TABLE "live_snapshots" ADD CONSTRAINT "live_snapshots_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts): the app
-- connects as the owning role; PostgREST anon/authenticated get nothing.
ALTER TABLE "live_snapshots" ENABLE ROW LEVEL SECURITY;
