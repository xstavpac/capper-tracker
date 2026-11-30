-- ingest_batches_source_check now also allows SCREENSHOT batches, keyed by sourceKey ("shot:<userId>:<request id>").
-- TELEGRAM and API_TOKEN keep exactly the conditions of 20261124120000_add_api_tokens, so every existing row passes.
ALTER TABLE "ingest_batches" DROP CONSTRAINT "ingest_batches_source_check";
ALTER TABLE "ingest_batches" ADD CONSTRAINT "ingest_batches_source_check" CHECK (
  ("sourceType" = 'TELEGRAM' AND "channelId" IS NOT NULL AND "messageId" IS NOT NULL)
  OR ("sourceType" IN ('API_TOKEN', 'SCREENSHOT') AND "sourceKey" IS NOT NULL)
);
