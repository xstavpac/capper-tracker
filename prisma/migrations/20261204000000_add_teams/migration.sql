-- Pro team identity table (NHL, NBA, NFL, MLB, WNBA), seeded from ESPN's core API by the team-data cron
-- (server/data/team-seed.ts). Additive only: nothing existing reads or joins it yet.

-- CreateTable
CREATE TABLE "teams" (
    "id" TEXT NOT NULL,
    "sportKey" TEXT NOT NULL,
    "espnId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "abbreviation" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "logoUrl" TEXT,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "teams_sportKey_espnId_key" ON "teams"("sportKey", "espnId");

-- CreateIndex
CREATE UNIQUE INDEX "teams_sportKey_slug_key" ON "teams"("sportKey", "slug");

-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts): the app
-- connects as the owning role; PostgREST anon/authenticated get nothing.
ALTER TABLE "teams" ENABLE ROW LEVEL SECURITY;
