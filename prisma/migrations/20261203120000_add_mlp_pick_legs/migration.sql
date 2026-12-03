-- MLP as one pick: a capper's MLP is ONE picks row (betType MLP) whose legs are rows of the existing legs table,
-- pointed at the pick (pickId) instead of a parlay_bets row. Additive only: a new enum value, new nullable columns,
-- parlayBetId relaxed to nullable, a unique index, a foreign key and a one-parent CHECK. No existing row changes.

-- AlterEnum
ALTER TYPE "BetType" ADD VALUE 'MLP';

-- AlterTable
ALTER TABLE "legs" ALTER COLUMN "parlayBetId" DROP NOT NULL;
ALTER TABLE "legs" ADD COLUMN "pickId" TEXT;
ALTER TABLE "legs" ADD COLUMN "pickedSide" "PickedSide";
ALTER TABLE "legs" ADD COLUMN "playerName" TEXT;
ALTER TABLE "legs" ADD COLUMN "propMarket" "PropMarket";
ALTER TABLE "legs" ADD COLUMN "gameNumber" INTEGER;

-- CreateIndex (also the index on pickId: it leads)
CREATE UNIQUE INDEX "legs_pickId_legIndex_key" ON "legs"("pickId", "legIndex");

-- AddForeignKey
ALTER TABLE "legs" ADD CONSTRAINT "legs_pickId_fkey" FOREIGN KEY ("pickId") REFERENCES "picks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every leg has exactly one parent: a parlay_bets row or an MLP pick. Not expressible in schema.prisma (see Leg).
ALTER TABLE "legs" ADD CONSTRAINT "legs_one_parent_check" CHECK (("parlayBetId" IS NULL) <> ("pickId" IS NULL));
