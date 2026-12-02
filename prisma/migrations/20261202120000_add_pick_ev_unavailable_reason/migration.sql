-- +EV diagnostics (lib/ev.ts EV_UNAVAILABLE_REASONS): why the latest EV check (import, T-20, T-2) could not price a
-- pick. Additive, nullable, no backfill (forward-only): every existing row stays null.

-- AlterTable
ALTER TABLE "picks" ADD COLUMN "evUnavailableReason" TEXT;

ALTER TABLE "picks" ADD CONSTRAINT "picks_evUnavailableReason_check"
    CHECK ("evUnavailableReason" IS NULL OR "evUnavailableReason" IN
        ('window_no_event', 'event_unmatched', 'event_started', 'line_mismatch', 'insufficient_books', 'market_missing', 'request_failed'));
