-- +EV: a pick whose market price is Pinnacle's own is stored 'unavailable' / priced_at_sharp (lib/ev.ts). Widens the
-- reason CHECK constraint only; no column, index or row changes.

ALTER TABLE "picks" DROP CONSTRAINT "picks_evUnavailableReason_check";

ALTER TABLE "picks" ADD CONSTRAINT "picks_evUnavailableReason_check"
    CHECK ("evUnavailableReason" IS NULL OR "evUnavailableReason" IN
        ('window_no_event', 'event_unmatched', 'event_started', 'line_mismatch', 'insufficient_books', 'market_missing', 'request_failed', 'priced_at_sharp'));
