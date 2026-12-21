-- Daily scoreboard of capper records (capper_day_records): one row per account x capper x Eastern day x league x
-- category x prop market x bet type x period x stake, holding that day's counts and units. Kept up to date by two
-- triggers on picks, so EVERY write path is covered without app code: imports, the bot API, manual picks, recipient /
-- private-client copies, grading, manual grades, MLP settles, edits, capper merges, deletes (capper and account
-- cascades too) and hand-run SQL fixes. See docs/capper-day-records.md. Nothing reads the table yet.
--
-- "Game" columns count a pick on the Eastern day of its GAME (gameTime) - records, tiles and windows. "Posted" columns
-- count it on the day it was POSTED (datePosted) - Most Active, Biggest Winners, the weekly "posted" counts.
-- Units are NUMERIC(18,9): a pick added and later taken back out returns the row exactly to where it was (float8 sums
-- would drift in the last bits). Each pick's value is the same float8 expression as WIN_UNITS, rounded to 9 places.
-- No foreign keys on purpose: a capper or account delete cascades to picks, whose delete trigger then writes here, and
-- an FK cascade on this table would race that write.
--
-- Prisma runs this file in one transaction. The LOCK holds pick writes for the few seconds the fill takes, so a pick
-- written meanwhile is counted once (by the trigger, after the fill), never twice or not at all.
-- lock_timeout: if a long transaction holds picks, fail the build (and retry it) instead of queuing every pick write
-- behind this one. work_mem: the fill's grouping spilled ~31 MB to disk at the default 4 MB on prod (measured
-- 2026-12-21, ~4 s); 64 MB keeps it in memory for this one statement. Both are LOCAL to this transaction.
SET LOCAL lock_timeout = '15s';
SET LOCAL work_mem = '64MB';
LOCK TABLE picks IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE capper_day_records (
  "userId"          TEXT    NOT NULL,
  "capperId"        TEXT    NOT NULL,
  "day"             DATE    NOT NULL,              -- Eastern calendar day
  "sportId"         TEXT    NOT NULL,
  "category"        TEXT    NOT NULL DEFAULT '',   -- '' = pick has no stored category
  "propMarket"      TEXT    NOT NULL DEFAULT '',   -- '' = not a player prop
  "betType"         "BetType" NOT NULL,
  "period"          "Period"  NOT NULL,
  "stake"           NUMERIC(8,2) NOT NULL,           -- units, 2 decimals (record by stake)
  "isMax"           BOOLEAN NOT NULL DEFAULT false,  -- capper called it a MAX play
  -- by game day
  "picks"           INTEGER NOT NULL DEFAULT 0,    -- any status
  "graded"          INTEGER NOT NULL DEFAULT 0,    -- gradedAt set, any status
  "wins"            INTEGER NOT NULL DEFAULT 0,
  "losses"          INTEGER NOT NULL DEFAULT 0,
  "pushes"          INTEGER NOT NULL DEFAULT 0,
  "unitsWon"        NUMERIC(18,9) NOT NULL DEFAULT 0,  -- WIN profit (odds 0 left out, as today)
  "unitsLost"       NUMERIC(18,9) NOT NULL DEFAULT 0,  -- LOSS stakes
  "unitsRisked"     NUMERIC(18,9) NOT NULL DEFAULT 0,  -- WIN + LOSS + PUSH stakes
  "zeroOddsWins"    INTEGER NOT NULL DEFAULT 0,        -- WIN at odds 0 (none exist; kept so today's rule still works)
  "pricedWins"      INTEGER NOT NULL DEFAULT 0,        -- wins / losses with a real price (Parlay Generator scoring)
  "pricedLosses"    INTEGER NOT NULL DEFAULT 0,
  "breakEvenSum"    NUMERIC(18,9) NOT NULL DEFAULT 0,  -- sum of those picks' break-even rates
  -- by posted day
  "postedPicks"     INTEGER NOT NULL DEFAULT 0,
  "postedWins"      INTEGER NOT NULL DEFAULT 0,
  "postedLosses"    INTEGER NOT NULL DEFAULT 0,
  "postedPushes"    INTEGER NOT NULL DEFAULT 0,
  "postedUnitsWon"  NUMERIC(18,9) NOT NULL DEFAULT 0,
  "postedUnitsLost" NUMERIC(18,9) NOT NULL DEFAULT 0,
  PRIMARY KEY ("userId", "day", "capperId", "sportId", "category", "propMarket", "betType", "period", "stake", "isMax")
);
ALTER TABLE capper_day_records ENABLE ROW LEVEL SECURITY;

-- Adds (sign = 1) or takes back (sign = -1) one pick's share of the scoreboard.
CREATE FUNCTION capper_day_records_apply(r picks, sign INTEGER) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  gday  DATE := (r."gameTime"   AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date;
  pday  DATE := (r."datePosted" AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date;
  w     INTEGER := CASE WHEN r.status = 'WIN'  THEN sign ELSE 0 END;
  l     INTEGER := CASE WHEN r.status = 'LOSS' THEN sign ELSE 0 END;
  pu    INTEGER := CASE WHEN r.status = 'PUSH' THEN sign ELSE 0 END;
  won   NUMERIC := CASE WHEN r.status = 'WIN' AND r.odds <> 0 THEN sign * round((r.units * (CASE WHEN r.odds > 0 THEN r.odds::float8 / 100 ELSE 100 / abs(r.odds)::float8 END))::numeric, 9) ELSE 0 END;
  lost  NUMERIC := CASE WHEN r.status = 'LOSS' THEN sign * round(r.units::numeric, 9) ELSE 0 END;
  risk  NUMERIC := CASE WHEN r.status IN ('WIN','LOSS','PUSH') THEN sign * round(r.units::numeric, 9) ELSE 0 END;
  zw    INTEGER := CASE WHEN r.status = 'WIN' AND r.odds = 0 THEN sign ELSE 0 END;
  be    NUMERIC := CASE WHEN r.status IN ('WIN','LOSS') THEN CASE WHEN r."oddsSource"::text = 'DEFAULTED' OR abs(r.odds) < 100 THEN NULL
       WHEN r."oddsSource" IS NOT NULL OR r.odds <> -110 OR r."betType"::text IN ('SPREAD', 'TOTAL')
         THEN round(CASE WHEN r.odds > 0 THEN 100.0 / (r.odds + 100) ELSE (-r.odds)::numeric / (-r.odds + 100) END, 9)
       ELSE NULL END END;
BEGIN
  INSERT INTO capper_day_records AS c ("userId","capperId","day","sportId","category","propMarket","betType","period","stake","isMax",
      "picks","graded","wins","losses","pushes","unitsWon","unitsLost","unitsRisked","zeroOddsWins","pricedWins","pricedLosses","breakEvenSum")
  VALUES (r."userId", r."capperId", gday, r."sportId", COALESCE(r.category, ''), COALESCE(r."propMarket"::text, ''), r."betType", r.period, round(r.units::numeric, 2), r."maxStake",
      sign, CASE WHEN r."gradedAt" IS NOT NULL THEN sign ELSE 0 END, w, l, pu, won, lost, risk, zw,
      CASE WHEN be IS NOT NULL AND r.status = 'WIN' THEN sign ELSE 0 END, CASE WHEN be IS NOT NULL AND r.status = 'LOSS' THEN sign ELSE 0 END,
      COALESCE(sign * be, 0))
  ON CONFLICT ("userId","day","capperId","sportId","category","propMarket","betType","period","stake","isMax") DO UPDATE SET
      "picks" = c."picks" + EXCLUDED."picks", "graded" = c."graded" + EXCLUDED."graded",
      "wins" = c."wins" + EXCLUDED."wins", "losses" = c."losses" + EXCLUDED."losses", "pushes" = c."pushes" + EXCLUDED."pushes",
      "unitsWon" = c."unitsWon" + EXCLUDED."unitsWon", "unitsLost" = c."unitsLost" + EXCLUDED."unitsLost",
      "unitsRisked" = c."unitsRisked" + EXCLUDED."unitsRisked", "zeroOddsWins" = c."zeroOddsWins" + EXCLUDED."zeroOddsWins",
      "pricedWins" = c."pricedWins" + EXCLUDED."pricedWins", "pricedLosses" = c."pricedLosses" + EXCLUDED."pricedLosses",
      "breakEvenSum" = c."breakEvenSum" + EXCLUDED."breakEvenSum";

  INSERT INTO capper_day_records AS c ("userId","capperId","day","sportId","category","propMarket","betType","period","stake","isMax",
      "postedPicks","postedWins","postedLosses","postedPushes","postedUnitsWon","postedUnitsLost")
  VALUES (r."userId", r."capperId", pday, r."sportId", COALESCE(r.category, ''), COALESCE(r."propMarket"::text, ''), r."betType", r.period, round(r.units::numeric, 2), r."maxStake",
      sign, w, l, pu, won, lost)
  ON CONFLICT ("userId","day","capperId","sportId","category","propMarket","betType","period","stake","isMax") DO UPDATE SET
      "postedPicks" = c."postedPicks" + EXCLUDED."postedPicks", "postedWins" = c."postedWins" + EXCLUDED."postedWins",
      "postedLosses" = c."postedLosses" + EXCLUDED."postedLosses", "postedPushes" = c."postedPushes" + EXCLUDED."postedPushes",
      "postedUnitsWon" = c."postedUnitsWon" + EXCLUDED."postedUnitsWon", "postedUnitsLost" = c."postedUnitsLost" + EXCLUDED."postedUnitsLost";
END $$;

CREATE FUNCTION capper_day_records_on_pick() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN PERFORM capper_day_records_apply(OLD, -1); END IF;
  IF TG_OP IN ('UPDATE', 'INSERT') THEN PERFORM capper_day_records_apply(NEW, 1); END IF;
  RETURN NULL;
END $$;

-- Every new or deleted pick (imports, bot, manual, copies, capper/account deletes, SQL editor fixes).
CREATE TRIGGER picks_scoreboard_insert_delete
  AFTER INSERT OR DELETE ON picks
  FOR EACH ROW EXECUTE FUNCTION capper_day_records_on_pick();

-- Only updates that change something the scoreboard counts (grading, manual grade, edits,
-- capper merge, league or category fixes). EV, odds-snapshot and label updates do not fire it.
CREATE TRIGGER picks_scoreboard_update
  AFTER UPDATE OF "userId","capperId","sportId","category","propMarket","betType","period","maxStake","oddsSource","status","units","odds","gameTime","datePosted","gradedAt" ON picks
  FOR EACH ROW
  WHEN (OLD."userId" IS DISTINCT FROM NEW."userId" OR OLD."capperId" IS DISTINCT FROM NEW."capperId"
     OR OLD."sportId" IS DISTINCT FROM NEW."sportId" OR OLD.category IS DISTINCT FROM NEW.category
     OR OLD."propMarket" IS DISTINCT FROM NEW."propMarket" OR OLD."oddsSource" IS DISTINCT FROM NEW."oddsSource"
     OR OLD."betType" IS DISTINCT FROM NEW."betType" OR OLD.period IS DISTINCT FROM NEW.period
     OR OLD."maxStake" IS DISTINCT FROM NEW."maxStake" OR OLD.status IS DISTINCT FROM NEW.status
     OR OLD.units IS DISTINCT FROM NEW.units OR OLD.odds IS DISTINCT FROM NEW.odds
     OR OLD."gameTime" IS DISTINCT FROM NEW."gameTime" OR OLD."datePosted" IS DISTINCT FROM NEW."datePosted"
     OR (OLD."gradedAt" IS NULL) IS DISTINCT FROM (NEW."gradedAt" IS NULL))
  EXECUTE FUNCTION capper_day_records_on_pick();

-- Fill from every existing pick (about 55,200 rows on prod on 2026-12-21, about 15 MB with its index).
-- Same per-pick values as capper_day_records_apply.
WITH v AS (
  SELECT p."userId", p."capperId", p."sportId", COALESCE(p.category, '') AS category, COALESCE(p."propMarket"::text, '') AS "propMarket", p."betType", p.period, round(p.units::numeric, 2) AS stake, p."maxStake" AS "isMax",
    (p."gameTime"   AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date AS gday,
    (p."datePosted" AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York')::date AS pday,
    (p."gradedAt" IS NOT NULL)::int AS graded,
    (p.status = 'WIN')::int AS w, (p.status = 'LOSS')::int AS l, (p.status = 'PUSH')::int AS pu,
    CASE WHEN p.status = 'WIN' AND p.odds <> 0 THEN round((p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100 ELSE 100 / abs(p.odds)::float8 END))::numeric, 9) ELSE 0 END AS won,
    CASE WHEN p.status = 'LOSS' THEN round(p.units::numeric, 9) ELSE 0 END AS lost,
    CASE WHEN p.status IN ('WIN','LOSS','PUSH') THEN round(p.units::numeric, 9) ELSE 0 END AS risk,
    (p.status = 'WIN' AND p.odds = 0)::int AS zw,
    CASE WHEN p.status IN ('WIN','LOSS') THEN CASE WHEN p."oddsSource"::text = 'DEFAULTED' OR abs(p.odds) < 100 THEN NULL
       WHEN p."oddsSource" IS NOT NULL OR p.odds <> -110 OR p."betType"::text IN ('SPREAD', 'TOTAL')
         THEN round(CASE WHEN p.odds > 0 THEN 100.0 / (p.odds + 100) ELSE (-p.odds)::numeric / (-p.odds + 100) END, 9)
       ELSE NULL END END AS be,
    p.status
  FROM picks p
),
s AS (
  SELECT "userId","capperId",gday AS day,"sportId",category,"propMarket","betType",period,stake,"isMax",
    1 AS n, graded, w, l, pu, won, lost, risk, zw,
    (be IS NOT NULL AND status = 'WIN')::int AS bw, (be IS NOT NULL AND status = 'LOSS')::int AS bl, COALESCE(be, 0) AS bes,
    0 AS pn, 0 AS pw, 0 AS pl, 0 AS ppu, 0::numeric AS pwon, 0::numeric AS plost
  FROM v
  UNION ALL
  SELECT "userId","capperId",pday,"sportId",category,"propMarket","betType",period,stake,"isMax",
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, w, l, pu, won, lost
  FROM v
)
INSERT INTO capper_day_records
SELECT "userId","capperId",day,"sportId",category,"propMarket","betType",period,stake,"isMax",
  sum(n)::int, sum(graded)::int, sum(w)::int, sum(l)::int, sum(pu)::int, sum(won), sum(lost), sum(risk), sum(zw)::int,
  sum(bw)::int, sum(bl)::int, sum(bes),
  sum(pn)::int, sum(pw)::int, sum(pl)::int, sum(ppu)::int, sum(pwon), sum(plost)
FROM s
GROUP BY 1,2,3,4,5,6,7,8,9,10;

-- Two small indexes for reads that stay on picks (raw SQL like the streak index: the id collation and the partial
-- WHERE are not expressible in schema.prisma - see docs/partial-indexes.md):
-- the partial edge day of "posted" windows (Most Active, Biggest Winners, weekly posted counts),
CREATE INDEX picks_user_posted_idx ON picks ("userId", "datePosted");
-- and Best / Worst last 20 (newest 20 graded picks per capper), which today sorts each capper's whole history.
CREATE INDEX picks_user_capper_graded_idx ON picks ("userId", "capperId", "gradedAt" DESC NULLS LAST, "createdAt" DESC, (id COLLATE "C") DESC)
  INCLUDE (status) WHERE status IN ('WIN', 'LOSS', 'PUSH');

