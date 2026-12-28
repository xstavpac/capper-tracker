-- Alternate-line fetches were reused for a whole Eastern day, so an evening pick could be priced from a morning
-- purchase. A fetch is now reused for one 2-hour window (bucket = floor(epoch ms / 7,200,000)), the same window as the
-- NBA prop and NHL event markets (odds_prop_fetches). Existing rows keep bucket 0 and are never matched again.
ALTER TABLE "odds_alt_line_fetches" ADD COLUMN "bucket" INTEGER NOT NULL DEFAULT 0;
DROP INDEX "odds_alt_line_fetches_eventId_marketKey_fetchDate_key";
CREATE UNIQUE INDEX "odds_alt_line_fetches_eventId_marketKey_fetchDate_bucket_key" ON "odds_alt_line_fetches"("eventId", "marketKey", "fetchDate", "bucket");
