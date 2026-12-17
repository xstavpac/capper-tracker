-- A capper's MAX play keeps its own "Record by stake" tile apart from plain 5u picks.
ALTER TABLE "picks" ADD COLUMN "maxStake" BOOLEAN NOT NULL DEFAULT false;
