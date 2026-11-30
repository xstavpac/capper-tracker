-- Screenshot import: unanswered screenshot picks go to the review queue under their own source.
-- Alone in its migration: Postgres cannot use a new enum value in the transaction that adds it, and the next
-- migration's CHECK names it.
ALTER TYPE "IngestSourceType" ADD VALUE 'SCREENSHOT';
