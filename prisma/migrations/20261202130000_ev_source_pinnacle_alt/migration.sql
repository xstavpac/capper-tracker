-- +EV: picks priced from Pinnacle's alternate_spreads / alternate_totals at the pick's exact number (ev-check cron,
-- T-20 / T-2) carry evSource 'pinnacle_alt'. Widens the CHECK constraint only; no data change.
ALTER TABLE "picks" DROP CONSTRAINT "picks_evSource_check";
ALTER TABLE "picks" ADD CONSTRAINT "picks_evSource_check" CHECK ("evSource" IS NULL OR "evSource" IN ('pinnacle', 'consensus', 'pinnacle_alt'));
