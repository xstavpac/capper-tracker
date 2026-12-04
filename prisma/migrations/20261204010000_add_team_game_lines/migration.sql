-- Regular-season games with closing lines for the five pro leagues, from ESPN's core API, written only by the
-- team-data cron's lines step (server/data/team-lines.ts). Additive only.

-- CreateTable
CREATE TABLE "team_game_lines" (
    "id" TEXT NOT NULL,
    "sportKey" TEXT NOT NULL,
    "espnEventId" TEXT NOT NULL,
    "season" INTEGER NOT NULL,
    "seasonType" INTEGER NOT NULL,
    "gameDate" TIMESTAMP(3) NOT NULL,
    "homeEspnId" TEXT NOT NULL,
    "awayEspnId" TEXT NOT NULL,
    "homeScore" INTEGER,
    "awayScore" INTEGER,
    "status" TEXT NOT NULL,
    "closeSpreadHome" DOUBLE PRECISION,
    "closeTotal" DOUBLE PRECISION,
    "closeMlHome" INTEGER,
    "closeMlAway" INTEGER,
    "provider" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_game_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "team_game_lines_sportKey_homeEspnId_gameDate_idx" ON "team_game_lines"("sportKey", "homeEspnId", "gameDate");

-- CreateIndex
CREATE INDEX "team_game_lines_sportKey_awayEspnId_gameDate_idx" ON "team_game_lines"("sportKey", "awayEspnId", "gameDate");

-- CreateIndex
CREATE UNIQUE INDEX "team_game_lines_sportKey_espnEventId_key" ON "team_game_lines"("sportKey", "espnEventId");

-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts).
ALTER TABLE "team_game_lines" ENABLE ROW LEVEL SECURITY;
