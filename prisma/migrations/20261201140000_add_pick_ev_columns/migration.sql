-- +EV badge (lib/ev.ts, server/data/ev-check.ts): small scalar columns on picks. Additive only, all nullable,
-- no backfill (forward-only: every existing pick stays null and never gets EV).

-- AlterTable
ALTER TABLE "picks"
    ADD COLUMN "evImportPct" DOUBLE PRECISION,
    ADD COLUMN "evCurrentPct" DOUBLE PRECISION,
    ADD COLUMN "evClosePct" DOUBLE PRECISION,
    ADD COLUMN "evFairProb" DOUBLE PRECISION,
    ADD COLUMN "evSource" TEXT,
    ADD COLUMN "evStatus" TEXT,
    ADD COLUMN "evSharpLine" DOUBLE PRECISION,
    ADD COLUMN "evSharpOdds" INTEGER,
    ADD COLUMN "evCheckedAt" TIMESTAMP(3),
    ADD COLUMN "evT20DoneAt" TIMESTAMP(3),
    ADD COLUMN "evT2DoneAt" TIMESTAMP(3),
    ADD COLUMN "evAlertedAt" TIMESTAMP(3);

ALTER TABLE "picks" ADD CONSTRAINT "picks_evSource_check" CHECK ("evSource" IS NULL OR "evSource" IN ('pinnacle', 'consensus'));
ALTER TABLE "picks" ADD CONSTRAINT "picks_evStatus_check"
    CHECK ("evStatus" IS NULL OR "evStatus" IN ('positive', 'confirmed', 'flipped', 'negative', 'unavailable'));

-- The ev-check cron's once-a-minute due query: picks with EV whose T-2 check has not run, by start time.
-- NOT expressible in schema.prisma (partial index) - see docs/partial-indexes.md. Every existing row has
-- "evStatus" NULL, so the index starts empty and builds instantly.
CREATE INDEX "picks_ev_due_idx" ON "picks"("gameTime") WHERE "evStatus" IS NOT NULL AND "evT2DoneAt" IS NULL;
