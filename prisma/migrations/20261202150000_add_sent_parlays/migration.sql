-- My Parlays: parlays the user sent to FanDuel from the Parlay Generator, and their legs. Additive only.

-- CreateTable
CREATE TABLE "sent_parlays" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mode" "ParlayRunMode" NOT NULL,
    "status" "PickStatus" NOT NULL DEFAULT 'PENDING',
    "gradedAt" TIMESTAMP(3),

    CONSTRAINT "sent_parlays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sent_parlay_legs" (
    "id" TEXT NOT NULL,
    "sentParlayId" TEXT NOT NULL,
    "legIndex" INTEGER NOT NULL,
    "pickId" TEXT,
    "eventId" TEXT NOT NULL,
    "betKey" TEXT NOT NULL,
    "leagueName" TEXT NOT NULL,
    "homeTeam" TEXT NOT NULL,
    "awayTeam" TEXT NOT NULL,
    "gameTime" TIMESTAMP(3) NOT NULL,
    "betType" "BetType" NOT NULL,
    "period" "Period" NOT NULL,
    "betDetail" TEXT,
    "line" DOUBLE PRECISION,
    "odds" INTEGER NOT NULL,
    "lineAdjusted" BOOLEAN NOT NULL DEFAULT false,
    "pickedSide" "PickedSide",
    "playerName" TEXT,
    "propMarket" "PropMarket",
    "status" "PickStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "sent_parlay_legs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sent_parlays_userId_status_sentAt_idx" ON "sent_parlays"("userId", "status", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "sent_parlays_userId_number_key" ON "sent_parlays"("userId", "number");

-- CreateIndex
CREATE INDEX "sent_parlay_legs_pickId_idx" ON "sent_parlay_legs"("pickId");

-- CreateIndex
CREATE UNIQUE INDEX "sent_parlay_legs_sentParlayId_legIndex_key" ON "sent_parlay_legs"("sentParlayId", "legIndex");

-- AddForeignKey
ALTER TABLE "sent_parlays" ADD CONSTRAINT "sent_parlays_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sent_parlay_legs" ADD CONSTRAINT "sent_parlay_legs_sentParlayId_fkey" FOREIGN KEY ("sentParlayId") REFERENCES "sent_parlays"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sent_parlay_legs" ADD CONSTRAINT "sent_parlay_legs_pickId_fkey" FOREIGN KEY ("pickId") REFERENCES "picks"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS on, no policies (project convention, rls-guard-acceptance-test.ts): the app connects as the owning role and
-- scopes every read and write to the session's userId; PostgREST anon/authenticated get nothing.
ALTER TABLE "sent_parlays" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sent_parlay_legs" ENABLE ROW LEVEL SECURITY;
