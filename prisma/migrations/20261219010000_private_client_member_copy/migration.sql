-- Private clients become full members whose account receives copies of the source account's picks.

-- The client's own account (linked at setup), when setup ran, and when the admin last paused them.
ALTER TABLE "private_clients" ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "setupAt" TIMESTAMP(3),
ADD COLUMN     "userId" TEXT;

CREATE UNIQUE INDEX "private_clients_userId_key" ON "private_clients"("userId");

ALTER TABLE "private_clients" ADD CONSTRAINT "private_clients_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One copy of a source pick per account: the history copy's ON CONFLICT target, so running it twice adds nothing.
-- Partial (copies only); not expressible in schema.prisma - see docs/partial-indexes.md.
-- Fails, and so does the deploy, if an account already holds two copies of one source pick. Checked first:
--   SELECT "userId", "sourcePickId", count(*) FROM picks WHERE "sourcePickId" IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1;
-- must return 0 rows (it did on 2026-12-18).
CREATE UNIQUE INDEX "picks_user_source_pick_key" ON "picks"("userId", "sourcePickId") WHERE "sourcePickId" IS NOT NULL;
