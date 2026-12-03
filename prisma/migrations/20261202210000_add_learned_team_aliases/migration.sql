-- Learned team aliases: a team spelling the user taught the importer through Needs review's "Other game…"
-- (per user, per league: NCAAB / NCAAF). Additive only.

-- CreateTable
CREATE TABLE "learned_team_aliases" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sportName" TEXT NOT NULL,
    "aliasText" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "sourceReviewItemId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learned_team_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "learned_team_aliases_userId_sportName_aliasText_key" ON "learned_team_aliases"("userId", "sportName", "aliasText");

-- AddForeignKey
ALTER TABLE "learned_team_aliases" ADD CONSTRAINT "learned_team_aliases_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts): the app connects as the owning role and
-- scopes every read and write to the session's userId; PostgREST anon/authenticated get nothing.
ALTER TABLE "learned_team_aliases" ENABLE ROW LEVEL SECURITY;
