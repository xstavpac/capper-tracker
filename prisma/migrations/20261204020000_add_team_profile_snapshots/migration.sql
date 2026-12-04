-- One profile row per pro team (current season), overwritten nightly by the team-data cron's profiles step
-- (server/data/team-profiles.ts). Additive only.

-- CreateTable
CREATE TABLE "team_profile_snapshots" (
    "id" TEXT NOT NULL,
    "sportKey" TEXT NOT NULL,
    "espnId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "abbreviation" TEXT NOT NULL,
    "logoUrl" TEXT,
    "season" INTEGER NOT NULL,
    "seasonLabel" TEXT NOT NULL,
    "wins" INTEGER NOT NULL,
    "losses" INTEGER NOT NULL,
    "otLosses" INTEGER,
    "ties" INTEGER,
    "homeRecord" TEXT NOT NULL,
    "awayRecord" TEXT NOT NULL,
    "last10Record" TEXT NOT NULL,
    "streak" TEXT,
    "atsW" INTEGER NOT NULL,
    "atsL" INTEGER NOT NULL,
    "atsP" INTEGER NOT NULL,
    "atsHomeW" INTEGER NOT NULL,
    "atsHomeL" INTEGER NOT NULL,
    "atsHomeP" INTEGER NOT NULL,
    "atsAwayW" INTEGER NOT NULL,
    "atsAwayL" INTEGER NOT NULL,
    "atsAwayP" INTEGER NOT NULL,
    "atsLast10W" INTEGER NOT NULL,
    "atsLast10L" INTEGER NOT NULL,
    "atsLast10P" INTEGER NOT NULL,
    "ouO" INTEGER NOT NULL,
    "ouU" INTEGER NOT NULL,
    "ouP" INTEGER NOT NULL,
    "ouHomeO" INTEGER NOT NULL,
    "ouHomeU" INTEGER NOT NULL,
    "ouHomeP" INTEGER NOT NULL,
    "ouAwayO" INTEGER NOT NULL,
    "ouAwayU" INTEGER NOT NULL,
    "ouAwayP" INTEGER NOT NULL,
    "ouLast10O" INTEGER NOT NULL,
    "ouLast10U" INTEGER NOT NULL,
    "ouLast10P" INTEGER NOT NULL,
    "mlFavW" INTEGER NOT NULL,
    "mlFavL" INTEGER NOT NULL,
    "mlDogW" INTEGER NOT NULL,
    "mlDogL" INTEGER NOT NULL,
    "stats" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_profile_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "team_profile_snapshots_sportKey_slug_idx" ON "team_profile_snapshots"("sportKey", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "team_profile_snapshots_sportKey_espnId_key" ON "team_profile_snapshots"("sportKey", "espnId");

-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts).
ALTER TABLE "team_profile_snapshots" ENABLE ROW LEVEL SECURITY;
