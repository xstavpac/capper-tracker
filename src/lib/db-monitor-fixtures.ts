// Real statement texts for db-monitor-acceptance-test.ts, exactly as Prisma
// sent them (query-log capture against the LOCAL dev DB, 2026-10-19): each code
// path was run with a logging PrismaClient installed as the app's client, on
// seeded rows that were deleted afterwards. `run` is the commit the text came
// from - 52a3260 is main, 1a96517 is #277's projected board read, b1b7874 is
// the commit before #128, where retired shapes A/B/C still ran. 52f483d is the
// ops-console capture (writes issued inside a rolled-back transaction); aacbcd6
// is the egress-plan capture (2026-10-20: roster, capper, tendency batch, the
// narrowed /picks and sport reads); 3c6cb08 is "Load older picks" (2026-10-20: the
// keyset page in each filter shape, its one-row reload, the per-day final scores). Three
// cron upserts need live score/stat feeds, so their text is production's own
// pg_stat_statements entry, copied from the DB Monitor page (run e769b64).
//
// pg_stat_statements stores the same text with literal constants swapped for
// $n; the test runs every fixture through that swap too.
//
// Generated - re-capture rather than hand-edit a statement.
export type StatementFixture = {
  name: string;
  run: string;
  sql: string;
  expectLabel: string | null;
  expectFlags: string[];
};

export const STATEMENT_FIXTURES: StatementFixture[] = [
  {
    "name": "board window, main (+-2 days, full row)",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"sportId\" = $2 AND \"public\".\"picks\".\"gameTime\" >= $3 AND \"public\".\"picks\".\"gameTime\" < $4) OFFSET $5",
    "expectLabel": "Board window",
    "expectFlags": []
  },
  {
    "name": "board window, #277 (+-6h, projected)",
    "run": "1a96517 (#277)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"sportId\" = $2 AND \"public\".\"picks\".\"gameTime\" >= $3 AND \"public\".\"picks\".\"gameTime\" <= $4) ORDER BY \"public\".\"picks\".\"gameTime\" ASC, \"public\".\"picks\".\"createdAt\" ASC, \"public\".\"picks\".\"id\" ASC OFFSET $5",
    "expectLabel": "Board window",
    "expectFlags": []
  },
  {
    "name": "category panel (SQL)",
    "run": "52a3260",
    "sql": "\n    WITH g AS (\n      SELECT\n        p.\"capperId\" AS cid,\n        p.category AS cat,\n        (count(*) FILTER (WHERE p.status = 'WIN'))::int AS w,\n        (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS l,\n        (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS pu,\n        min((lpad(round(extract(epoch FROM p.\"createdAt\") * 1000)::bigint::text, 15, '0') || p.id) COLLATE \"C\") AS k\n      FROM picks p\n      WHERE p.\"userId\" = $1 AND p.category IS NOT NULL\n        AND p.\"sportId\" IN (SELECT id FROM sports WHERE name = $2)\n      GROUP BY p.\"capperId\", p.category\n    ),\n    r AS (\n      SELECT g.*,\n        (sum(w) OVER (PARTITION BY cat))::int AS cw,\n        (sum(l) OVER (PARTITION BY cat))::int AS cl,\n        (sum(pu) OVER (PARTITION BY cat))::int AS cpu,\n        row_number() OVER (\n          PARTITION BY cat\n          ORDER BY (w + l + pu >= $3) DESC,\n                   CASE WHEN w + l > 0 THEN (w::float8 / (w + l)::float8) * 100 ELSE 0 END DESC,\n                   k\n        ) AS rk\n      FROM g\n    )\n    SELECT cid AS \"capperId\", cat AS \"category\", w AS \"wins\", l AS \"losses\", pu AS \"pushes\", k AS \"firstAnyKey\",\n           cw AS \"categoryWins\", cl AS \"categoryLosses\", cpu AS \"categoryPushes\"\n    FROM r WHERE rk <= $4\n  ",
    "expectLabel": "Category panel",
    "expectFlags": []
  },
  {
    "name": "record bundle (SQL)",
    "run": "52a3260",
    "sql": "\n    WITH\n      base AS MATERIALIZED (\n        SELECT p.\"capperId\" AS \"capperId\", s.name AS sport, p.category, p.status,\n               p.\"gameTime\" AS \"gameTime\", p.\"createdAt\" AS \"createdAt\", p.id AS id\n        FROM picks p\n        JOIN sports s ON s.id = p.\"sportId\"\n        WHERE p.\"userId\" = $1\n          -- = ANY(array), not IN (SELECT cid FROM ids) over a VALUES CTE - the\n          -- subquery form measurably changed the plan (EXPLAIN, design doc Q7):\n          -- Postgres pushed it down as a semi-join applied AFTER the sports\n          -- join (every userId+status row joined to sports first, THEN\n          -- capperId-filtered), scanning the whole (userId,status) index slice\n          -- regardless of how few cappers were requested - ~66ms/12k buffer\n          -- hits for an 8-of-110-capper call on the synthetic heavy user\n          -- (§9's numbers). ANY(array) applies the capperId filter directly on\n          -- the index scan, before the sports join - ~5ms/1.6k buffer hits for\n          -- the same call. Existing (userId, capperId) index still isn't the\n          -- one used (Postgres prefers (userId, status) here, status being\n          -- more selective against 110 cappers' pooled history) - no new\n          -- index needed, this was a query-shape issue, not a missing index.\n          AND p.\"capperId\" = ANY($2::text[])\n          AND p.status IN ('WIN', 'LOSS', 'PUSH')\n      ),\n\n      \"cardReq\"(cid, sport, cat) AS (SELECT NULL::text, NULL::text, NULL::text WHERE FALSE),\n      cards AS (\n        SELECT r.cid, r.sport, r.cat,\n          (count(*) FILTER (WHERE b.status = 'WIN'))::int                          AS \"oWins\",\n          (count(*) FILTER (WHERE b.status = 'LOSS'))::int                         AS \"oLosses\",\n          (count(*) FILTER (WHERE b.status = 'PUSH'))::int                         AS \"oPushes\",\n          (count(*) FILTER (WHERE b.status = 'WIN'  AND b.sport = r.sport))::int   AS \"lWins\",\n          (count(*) FILTER (WHERE b.status = 'LOSS' AND b.sport = r.sport))::int   AS \"lLosses\",\n          (count(*) FILTER (WHERE b.status = 'PUSH' AND b.sport = r.sport))::int   AS \"lPushes\"\n        FROM \"cardReq\" r\n        LEFT JOIN base b ON b.\"capperId\" = r.cid AND b.category = r.cat\n        GROUP BY r.cid, r.sport, r.cat\n      ),\n\n      \"catReq\"(cid, cat) AS (SELECT NULL::text, NULL::text WHERE FALSE),\n      catrec AS (\n        SELECT q.cid, q.cat,\n          (count(*) FILTER (WHERE b.status = 'WIN'))::int  AS wins,\n          (count(*) FILTER (WHERE b.status = 'LOSS'))::int AS losses,\n          (count(*) FILTER (WHERE b.status = 'PUSH'))::int AS pushes\n        FROM \"catReq\" q\n        LEFT JOIN base b ON b.\"capperId\" = q.cid AND b.category = q.cat\n        GROUP BY q.cid, q.cat\n      ),\n\n      -- Current overall streak (gaps-and-islands, same shape as queryCurrentStreaks,\n      -- window = ALL - no gradedAt gate).\n      d AS (\n        SELECT p.\"capperId\" AS cid, p.status::text AS st,\n          row_number() OVER (PARTITION BY p.\"capperId\" ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC) AS rn\n        FROM base p WHERE p.status IN ('WIN', 'LOSS')\n      ),\n      streaks AS (\n        SELECT d.cid, lead.st AS type,\n          (COALESCE(min(d.rn) FILTER (WHERE d.st <> lead.st) - 1, count(*)))::int AS count\n        FROM d JOIN d lead ON lead.cid = d.cid AND lead.rn = 1\n        GROUP BY d.cid, lead.st\n      ),\n\n      -- Capper-wide last N decided picks (every category, every league).\n      r AS (\n        SELECT p.\"capperId\" AS cid, p.status,\n          row_number() OVER (PARTITION BY p.\"capperId\" ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC) AS rn\n        FROM base p\n      ),\n      last20 AS (\n        SELECT cid,\n          (count(*))::int                                                      AS decided,\n          (count(*) FILTER (WHERE status = 'WIN'  AND rn <= $3))::int AS wins,\n          (count(*) FILTER (WHERE status = 'LOSS' AND rn <= $4))::int AS losses,\n          (count(*) FILTER (WHERE status = 'PUSH' AND rn <= $5))::int AS pushes\n        FROM r GROUP BY cid\n      )\n    SELECT jsonb_build_object(\n      'cards',   COALESCE((SELECT jsonb_agg(to_jsonb(cards))   FROM cards),   '[]'::jsonb),\n      'catrec',  COALESCE((SELECT jsonb_agg(to_jsonb(catrec))  FROM catrec),  '[]'::jsonb),\n      'streaks', COALESCE((SELECT jsonb_agg(to_jsonb(streaks)) FROM streaks), '[]'::jsonb),\n      'last20',  COALESCE((SELECT jsonb_agg(to_jsonb(last20))  FROM last20),  '[]'::jsonb)\n    ) AS out\n  ",
    "expectLabel": "Record bundle",
    "expectFlags": []
  },
  {
    "name": "slip id IN",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"id\" IN ($2,$3)) OFFSET $4",
    "expectLabel": "Slip id IN",
    "expectFlags": []
  },
  {
    "name": "capper comparison",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"gradedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" = $2) ORDER BY \"public\".\"picks\".\"gameTime\" ASC OFFSET $3",
    "expectLabel": "Capper comparison",
    "expectFlags": []
  },
  {
    "name": "/picks date range",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" >= $2 AND \"public\".\"picks\".\"gameTime\" < $3) ORDER BY \"public\".\"picks\".\"gameTime\" DESC OFFSET $4",
    "expectLabel": "/picks",
    "expectFlags": []
  },
  {
    "name": "/picks pending",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\")) ORDER BY \"public\".\"picks\".\"gameTime\" ASC OFFSET $3",
    "expectLabel": "/picks",
    "expectFlags": []
  },
  {
    "name": "grading pending count()",
    "run": "52a3260",
    "sql": "SELECT COUNT(*) FROM (SELECT \"public\".\"picks\".\"id\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" >= $3) OFFSET $4) AS \"sub\"",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "grading pending findMany",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" >= $3) ORDER BY \"public\".\"picks\".\"gameTime\" ASC LIMIT $4 OFFSET $5",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "fuzzy grading",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" IN (CAST($2::text AS \"public\".\"PickStatus\"),CAST($3::text AS \"public\".\"PickStatus\"),CAST($4::text AS \"public\".\"PickStatus\")) AND \"public\".\"picks\".\"gradedViaFuzzyMatch\" = $5 AND \"public\".\"picks\".\"gameTime\" >= $6) ORDER BY \"public\".\"picks\".\"gameTime\" DESC LIMIT $7 OFFSET $8",
    "expectLabel": "Fuzzy grading",
    "expectFlags": []
  },
  {
    "name": "/cappers page bundle (loadCappersPageBundle; was an unlabeled control until 2026-12-08)",
    "run": "52a3260",
    "sql": "\n    WITH w(win, wstart, wend) AS (VALUES ($1::text, NULL::timestamp, NULL::timestamp)),\n    roster AS (SELECT id, name, \"colorTag\", \"isFavorite\", \"createdAt\" FROM cappers WHERE \"userId\" = $2 AND NOT \"isTest\"),\nut AS (\n    SELECT\n      p.\"capperId\" AS \"capperId\",\n      w.win AS \"window\",\n      \n      count(*)::int AS \"nPicks\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\",\n      COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS \"unitsWon\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS \"unitsRisked\",\n      COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS \"zeroOddsWinFlags\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    \n    WHERE p.\"userId\" = $3 \n    GROUP BY p.\"capperId\",w.win\n  ),\nut_r AS (SELECT * FROM ut WHERE \"capperId\" IN (SELECT id FROM roster)),\ne AS (\n        SELECT r.id AS cid, r.name, r.\"colorTag\", r.\"isFavorite\",\n          COALESCE(t.wins, 0)::int AS wins, COALESCE(t.losses, 0)::int AS losses, COALESCE(t.pushes, 0)::int AS pushes,\n          COALESCE(t.\"unitsWon\", 0)::float8 AS \"unitsWon\", COALESCE(t.\"unitsLost\", 0)::float8 AS \"unitsLost\",\n          COALESCE(t.\"unitsRisked\", 0)::float8 AS \"unitsRisked\", COALESCE(t.\"zeroOddsWinFlags\", 0)::int AS \"zeroOddsWinFlags\"\n        FROM roster r LEFT JOIN ut t ON t.\"capperId\" = r.id\n        \n      ),\ne_k AS (\n        SELECT x.*, ((CASE WHEN (x.net_raw * 100::float8) - floor((x.net_raw * 100::float8)) >= 0.5::float8 THEN ceil((x.net_raw * 100::float8)) ELSE floor((x.net_raw * 100::float8)) END) / 100::float8) AS net_r,\n          CASE WHEN x.\"unitsRisked\" > 0 THEN ((CASE WHEN (x.roi_raw * 100::float8) - floor((x.roi_raw * 100::float8)) >= 0.5::float8 THEN ceil((x.roi_raw * 100::float8)) ELSE floor((x.roi_raw * 100::float8)) END) / 100::float8) ELSE 0::float8 END AS roi_r\n        FROM (\n          SELECT e.*, e.wins + e.losses + e.pushes AS decided,\n            e.uw_eff - e.\"unitsLost\" AS net_raw,\n            CASE WHEN e.\"unitsRisked\" > 0 THEN (e.uw_eff - e.\"unitsLost\") / e.\"unitsRisked\" * 100::float8 ELSE 0::float8 END AS roi_raw,\n            CASE WHEN e.wins + e.losses > 0 THEN e.wins::float8 / (e.wins + e.losses)::float8 * 100::float8 ELSE 0::float8 END AS win_pct\n          FROM (\n            SELECT e0.*,\n              CASE WHEN e0.\"zeroOddsWinFlags\" = 0 THEN e0.\"unitsWon\"\n                   WHEN (e0.\"zeroOddsWinFlags\" & 4) <> 0 OR (e0.\"zeroOddsWinFlags\" & 3) = 3 THEN 'NaN'::float8\n                   WHEN (e0.\"zeroOddsWinFlags\" & 1) <> 0 THEN 'Infinity'::float8\n                   ELSE '-Infinity'::float8 END AS uw_eff\n            FROM e e0\n          ) e\n        ) x\n      ),\nfil AS (\n      SELECT e_k.*, row_number() OVER (ORDER BY (decided = 0 OR roi_r = 'NaN'::float8), roi_r DESC, (net_r = 'NaN'::float8), net_r DESC, lower(name) COLLATE \"C\", name COLLATE \"C\", cid COLLATE \"C\") AS rn, count(*) OVER () AS total\n      FROM e_k WHERE decided >= $4\n    ),\npg AS (SELECT * FROM fil WHERE rn > (LEAST($5::int, GREATEST(1, CEIL(total::float8 / $6::float8)::int)) - 1) * $7 AND rn <= LEAST($8::int, GREATEST(1, CEIL(total::float8 / $9::float8)::int)) * $10),\ntop AS (\n      SELECT * FROM e_k\n      WHERE decided >= $11 AND net_r > 0 AND net_r < 'Infinity'::float8 AND wins > losses\n      ORDER BY net_r DESC, win_pct DESC, decided DESC, (net_r = 'NaN'::float8), net_r DESC, lower(name) COLLATE \"C\", name COLLATE \"C\", cid COLLATE \"C\"\n      LIMIT $12),\ndisp AS (SELECT cid FROM pg),\nst_u AS (\n    WITH d AS (\n      SELECT\n        p.\"capperId\" AS cid,\n        w.win,\n        p.status::text AS st,\n        row_number() OVER (PARTITION BY p.\"capperId\", w.win ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC) AS rn\n      FROM picks p\n      JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n      WHERE p.\"userId\" = $13 AND p.status IN ('WIN', 'LOSS')  \n    )\n    SELECT\n      d.cid AS \"capperId\",\n      d.win AS \"window\",\n      lead.st AS \"type\",\n      COALESCE(min(d.rn) FILTER (WHERE d.st <> lead.st) - 1, count(*))::int AS \"count\"\n    FROM d\n    JOIN d lead ON lead.cid = d.cid AND lead.win = d.win AND lead.rn = 1\n    GROUP BY d.cid, d.win, lead.st\n  ),\nst AS (SELECT * FROM st_u WHERE \"capperId\" IN (SELECT cid FROM pg)),\nsp AS (\n    WITH g AS (\n      SELECT\n        p.\"capperId\" AS cid,\n        p.category AS cat,\n        (count(*) FILTER (WHERE p.status = 'WIN'))::int AS w,\n        (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS l,\n        (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS pu,\n        min((lpad(round(extract(epoch FROM p.\"createdAt\") * 1000)::bigint::text, 15, '0') || p.id) COLLATE \"C\") AS k\n      FROM picks p\n      WHERE p.\"userId\" = $14 AND p.status IN ('WIN', 'LOSS', 'PUSH')  AND p.\"capperId\" IN (SELECT cid FROM pg)\n      GROUP BY p.\"capperId\", p.category\n    ),\n    t AS (\n      SELECT g.*,\n        (sum(w + l + pu) OVER (PARTITION BY cid))::int AS total,\n        (sum(w) OVER (PARTITION BY cid))::int AS tw,\n        (sum(l) OVER (PARTITION BY cid))::int AS tl\n      FROM g\n    )\n    SELECT cid AS \"capperId\", cat AS \"category\", w AS \"wins\", l AS \"losses\", pu AS \"pushes\", k AS \"firstDecidedKey\",\n           total AS \"decidedTotal\", tw AS \"totalWins\", tl AS \"totalLosses\"\n    FROM t\n    WHERE cat IS NOT NULL AND (w + l + pu) >= $15 AND (w + l + pu)::float8 / total::float8 >= $16::float8\n  ),\nsl AS (\n      SELECT cid AS \"capperId\", count(*)::int AS n, jsonb_agg(cum ORDER BY rn DESC) AS pts\n      FROM (\n        SELECT cid, rn, sum(delta) OVER (PARTITION BY cid ORDER BY rn DESC) AS cum\n        FROM (\n          SELECT p.\"capperId\" AS cid,\n            CASE p.status WHEN 'WIN' THEN COALESCE(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END), 0) WHEN 'LOSS' THEN -p.units ELSE 0 END::float8 AS delta,\n            row_number() OVER (PARTITION BY p.\"capperId\" ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC) AS rn\n          FROM picks p\n          WHERE p.\"userId\" = $17 AND p.\"capperId\" IN (SELECT cid FROM disp) AND p.status IN ('WIN', 'LOSS', 'PUSH')\n        ) r\n        WHERE rn <= $18\n      ) s\n      GROUP BY cid\n    ),\ntsl AS (\n      SELECT cid AS \"capperId\", max(i)::int AS n, jsonb_agg(cum ORDER BY i) FILTER (WHERE i % step = 0 OR i = cnt) AS pts\n      FROM (\n        SELECT cid, i, cnt, cum, GREATEST(1, CEIL(cnt::float8 / $19::float8)::int) AS step\n        FROM (\n          SELECT cid, i, cum, max(i) OVER (PARTITION BY cid) AS cnt\n          FROM (\n            SELECT cid, row_number() OVER (PARTITION BY cid ORDER BY gt, ca, id) AS i,\n              sum(delta) OVER (PARTITION BY cid ORDER BY gt, ca, id) AS cum\n            FROM (\n              SELECT p.\"capperId\" AS cid, p.\"gameTime\" AS gt, p.\"createdAt\" AS ca, p.id COLLATE \"C\" AS id,\n                CASE p.status WHEN 'WIN' THEN COALESCE(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END), 0) WHEN 'LOSS' THEN -p.units ELSE 0 END::float8 AS delta\n              FROM picks p\n              JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n              WHERE p.\"userId\" = $20 AND p.\"capperId\" IN (SELECT cid FROM top) AND p.status IN ('WIN', 'LOSS', 'PUSH')\n            ) g\n          ) r\n        ) c\n      ) t\n      GROUP BY cid\n    ),\nma AS (\n      SELECT r.id AS \"capperId\", r.name, r.\"colorTag\", m.n AS \"pickCount\", (sum(m.n) OVER ())::int AS \"totalPicks\"\n      FROM (SELECT p.\"capperId\" AS cid, count(*)::int AS n FROM picks p WHERE p.\"userId\" = $21 AND p.\"datePosted\" >= $22::timestamp  GROUP BY p.\"capperId\") m\n      JOIN roster r ON r.id = m.cid\n      ORDER BY m.n DESC, r.\"isFavorite\" DESC, r.name, r.id\n      LIMIT $23\n    ),\nwin AS (\n    SELECT h.cid AS \"capperId\", h.name, h.\"colorTag\", h.net_r AS \"netUnits\", h.wins, h.losses, h.pushes\n    FROM (\n      SELECT g.cid, r.name, r.\"colorTag\", ((CASE WHEN (g.net_raw * 100::float8) - floor((g.net_raw * 100::float8)) >= 0.5::float8 THEN ceil((g.net_raw * 100::float8)) ELSE floor((g.net_raw * 100::float8)) END) / 100::float8) AS net_r, g.wins, g.losses, g.pushes\n      FROM (\n        SELECT a.cid, a.wins, a.losses, a.pushes, CASE WHEN a.\"zeroOddsWinFlags\" = 0 THEN a.\"unitsWon\"\n                   WHEN (a.\"zeroOddsWinFlags\" & 4) <> 0 OR (a.\"zeroOddsWinFlags\" & 3) = 3 THEN 'NaN'::float8\n                   WHEN (a.\"zeroOddsWinFlags\" & 1) <> 0 THEN 'Infinity'::float8\n                   ELSE '-Infinity'::float8 END - a.\"unitsLost\" AS net_raw\n        FROM (\n          SELECT p.\"capperId\" AS cid,\n            (count(*) FILTER (WHERE p.status = 'WIN'))::int AS wins,\n            (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS losses,\n            (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS pushes,\n            COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END)) FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS \"unitsWon\",\n            COALESCE(sum(p.units) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\",\n            COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS \"zeroOddsWinFlags\"\n          FROM picks p\n          WHERE p.\"userId\" = $24 AND p.\"datePosted\" >= $25::timestamp \n          GROUP BY p.\"capperId\"\n        ) a\n      ) g\n      JOIN roster r ON r.id = g.cid\n    ) h\n    WHERE h.net_r > 0 AND h.net_r < 'Infinity'::float8\n    ORDER BY h.net_r DESC, lower(h.name) COLLATE \"C\", h.name COLLATE \"C\", h.cid COLLATE \"C\"\n    LIMIT $26\n  ),\ndl AS (\n      SELECT r.id AS cid, q.win, q.\"gameTime\" AS gt,\n        row_number() OVER (PARTITION BY r.id ORDER BY q.\"gameTime\" DESC, q.\"createdAt\" DESC, q.id COLLATE \"C\" DESC) AS rn\n      FROM roster r\n      CROSS JOIN LATERAL (\n        SELECT (p.status = 'WIN') AS win, p.\"gameTime\", p.\"createdAt\", p.id\n        FROM picks p\n        WHERE p.\"userId\" = $27 AND p.\"capperId\" = r.id AND p.status IN ('WIN', 'LOSS')\n        ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n        LIMIT $28\n      ) q\n    ),\nconsistent AS (\n      SELECT b.cid AS \"capperId\", r.name, r.\"colorTag\", b.blocks, b.sd::float8 AS sd\n      FROM (\n        SELECT cid, sum(n) AS n, sum(w) AS tw,\n          round(stddev_pop(w::numeric * 100 / n), 9) AS sd,\n          array_agg(round(w::numeric * 100 / n, 4)::float8 ORDER BY blk) AS blocks\n        FROM (\n          SELECT cid, blk, count(*) AS n, count(*) FILTER (WHERE win) AS w\n          FROM (\n            SELECT cid, win, ($29::int - rn) / $30::int AS blk\n            FROM dl WHERE rn <= $31::int\n          ) y\n          GROUP BY cid, blk\n        ) x\n        GROUP BY cid\n      ) b\n      JOIN roster r ON r.id = b.cid\n      WHERE b.n = $32::int\n        AND b.tw::numeric * 100 / b.n >= $33::int\n      ORDER BY b.sd ASC, b.tw DESC, r.id COLLATE \"C\"\n      LIMIT $34\n    ),\nstt AS (SELECT * FROM st_u WHERE \"capperId\" IN (SELECT cid FROM top)),\nag AS (\n      SELECT GROUPING(c.dw, c.gw)::int AS g, c.dw, c.gw,\n        COALESCE(sum(c.n), 0)::int AS n,\n        count(DISTINCT c.cid)::int AS nc,\n        (count(DISTINCT c.cid) FILTER (WHERE c.cur))::int AS cur,\n        COALESCE(sum(c.uw), 0)::float8 AS uw, COALESCE(sum(c.ul), 0)::float8 AS ul, COALESCE(sum(c.ur), 0)::float8 AS ur\n      FROM (\n        SELECT x.cid, x.dw, x.gw, x.cur, count(*) AS n,\n          sum(x.win_units) FILTER (WHERE x.status = 'WIN' AND x.odds <> 0) AS uw,\n          sum(x.units) FILTER (WHERE x.status = 'LOSS') AS ul,\n          sum(x.units) FILTER (WHERE x.status IN ('WIN', 'LOSS', 'PUSH')) AS ur\n        FROM (\n          SELECT p.\"capperId\" AS cid, p.status, p.units, p.odds, p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) AS win_units, (true) AS cur,\n            CASE WHEN floor(extract(epoch FROM p.\"datePosted\" - k.t0) / $35::int)::int BETWEEN 0 AND $36 THEN floor(extract(epoch FROM p.\"datePosted\" - k.t0) / $37::int)::int END AS dw,\n            CASE WHEN p.\"gradedAt\" IS NOT NULL AND floor(extract(epoch FROM p.\"gameTime\" - k.t0) / $38::int)::int BETWEEN 0 AND $39 THEN floor(extract(epoch FROM p.\"gameTime\" - k.t0) / $40::int)::int END AS gw\n          FROM picks p CROSS JOIN (SELECT $41::timestamp AS t0 OFFSET 0) k\n          WHERE p.\"userId\" = $42 AND p.\"capperId\" IN (SELECT id FROM roster) \n        ) x\n        GROUP BY x.cid, x.dw, x.gw, x.cur\n      ) c\n      GROUP BY GROUPING SETS ((), (c.dw), (c.gw))\n    ),\nov AS (\n      SELECT\n        (SELECT count(*) FROM roster)::int AS \"capperCount\",\n        (SELECT count(*) FROM roster WHERE \"isFavorite\")::int AS \"favCount\",\n        (SELECT count(*) FROM roster WHERE \"createdAt\" >= $43::timestamp)::int AS \"newMonth\",\n        (SELECT jsonb_agg((SELECT count(*) FROM roster r WHERE e.k = $44::int OR r.\"createdAt\" < e.t)::int ORDER BY e.k) FROM (VALUES ($45::int, $46::timestamp),($47::int, $48::timestamp),($49::int, $50::timestamp),($51::int, $52::timestamp),($53::int, $54::timestamp),($55::int, $56::timestamp),($57::int, $58::timestamp),($59::int, $60::timestamp)) e(k, t)) AS wk_tracked,\n        (SELECT cur FROM ag WHERE g = 3) AS cur,\n        (SELECT jsonb_agg(jsonb_build_array(dw, n, nc)) FROM ag WHERE g = 1 AND dw IS NOT NULL) AS wk_posted,\n        (SELECT jsonb_agg(jsonb_build_array(gw, uw, ul, ur)) FROM ag WHERE g = 2 AND gw IS NOT NULL) AS wk_graded,\n        (SELECT COALESCE(sum(wins), 0) FROM ut_r)::int AS wins, (SELECT COALESCE(sum(losses), 0) FROM ut_r)::int AS losses,\n        (SELECT COALESCE(sum(pushes), 0) FROM ut_r)::int AS pushes,\n        (SELECT COALESCE(sum(\"unitsWon\"), 0) FROM ut_r)::float8 AS \"unitsWon\", (SELECT COALESCE(sum(\"unitsLost\"), 0) FROM ut_r)::float8 AS \"unitsLost\",\n        (SELECT COALESCE(sum(\"unitsRisked\"), 0) FROM ut_r)::float8 AS \"unitsRisked\"\n    )\n    SELECT jsonb_build_object($61::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM ov o), '[]'::jsonb), $62::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM pg o), '[]'::jsonb), $63::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM top o), '[]'::jsonb), $64::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM st o), '[]'::jsonb), $65::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM stt o), '[]'::jsonb), $66::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM sp o), '[]'::jsonb), $67::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM sl o), '[]'::jsonb), $68::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM tsl o), '[]'::jsonb), $69::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM ma o), '[]'::jsonb), $70::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM win o), '[]'::jsonb), $71::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM consistent o), '[]'::jsonb)) AS out\n  ",
    "expectLabel": "/cappers page bundle",
    "expectFlags": []
  },
  {
    "name": "control: /cappers/[id] bundle",
    "run": "52a3260",
    "sql": "\n    WITH w(win, wstart, wend) AS (VALUES ($1::text, NULL::timestamp, NULL::timestamp)), totals AS (SELECT * FROM (\n    SELECT\n      p.\"capperId\" AS \"capperId\",\n      w.win AS \"window\",\n      \n      count(*)::int AS \"nPicks\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\",\n      COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS \"unitsWon\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS \"unitsRisked\",\n      COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS \"zeroOddsWinFlags\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    \n    WHERE p.\"userId\" = $2 AND p.\"capperId\" IN ($3)\n    GROUP BY p.\"capperId\",w.win\n  ) t WHERE t.\"window\" = $4), sportTotals AS (SELECT * FROM (\n    SELECT\n      p.\"capperId\" AS \"capperId\",\n      w.win AS \"window\",\n      s.name AS \"sport\",\n      count(*)::int AS \"nPicks\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\",\n      COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS \"unitsWon\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS \"unitsRisked\",\n      COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS \"zeroOddsWinFlags\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    JOIN sports s ON s.id = p.\"sportId\"\n    WHERE p.\"userId\" = $5 AND p.\"capperId\" IN ($6)\n    GROUP BY p.\"capperId\",w.win,s.name\n  ) t WHERE t.\"window\" = $7), tiles AS (\n    SELECT\n      w.win AS \"window\",\n      s.name AS \"sport\",\n      p.category AS \"category\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\",\n      COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END)) FILTER (WHERE p.status = 'WIN'), 0)::float8 AS \"unitsWon\",\n      COALESCE(sum(p.units) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    JOIN sports s ON s.id = p.\"sportId\"\n    WHERE p.\"userId\" = $8 AND p.\"capperId\" = $9\n      AND p.status IN ('WIN', 'LOSS', 'PUSH')\n      AND p.category IS NOT NULL\n      \n    GROUP BY w.win,s.name,p.category\n  ), firstKeys AS (\n    SELECT s.name AS \"sport\", min((lpad(round(extract(epoch FROM p.\"gameTime\") * 1000)::bigint::text, 15, '0') || lpad(round(extract(epoch FROM p.\"createdAt\") * 1000)::bigint::text, 15, '0') || p.id) COLLATE \"C\") AS \"firstKey\"\n    FROM picks p\n    JOIN sports s ON s.id = p.\"sportId\"\n    WHERE p.\"userId\" = $10 AND p.\"capperId\" = $11\n    GROUP BY s.name\n  ), recent AS (\n    SELECT row_number() OVER (ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC)::int AS \"rn\",\n           p.id AS \"id\", p.\"awayTeam\" AS \"awayTeam\", p.\"homeTeam\" AS \"homeTeam\",\n           p.\"betDetail\" AS \"betDetail\", p.\"betType\"::text AS \"betType\", p.line AS \"line\",\n           p.odds AS \"odds\", p.units AS \"units\",\n           round(extract(epoch FROM p.\"gameTime\") * 1000)::bigint AS \"gameTime\",\n           p.status::text AS \"status\", s.name AS \"sport\"\n    FROM picks p\n    JOIN sports s ON s.id = p.\"sportId\"\n    WHERE p.\"userId\" = $12 AND p.\"capperId\" = $13  \n    ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n    LIMIT $14::int\n  ), series AS (\n    SELECT p.id AS \"id\",\n           round(extract(epoch FROM p.\"createdAt\") * 1000)::bigint AS \"createdAt\",\n           round(extract(epoch FROM p.\"gameTime\") * 1000)::bigint AS \"gameTime\",\n           CASE WHEN p.\"gradedAt\" IS NULL THEN NULL ELSE round(extract(epoch FROM p.\"gradedAt\") * 1000)::bigint END AS \"gradedAt\",\n           p.status::text AS \"status\", p.units AS \"units\", p.odds AS \"odds\", s.name AS \"sport\"\n    FROM picks p\n    JOIN sports s ON s.id = p.\"sportId\"\n    WHERE p.\"userId\" = $15 AND p.\"capperId\" = $16\n      AND p.status IN ('WIN', 'LOSS', 'PUSH')\n    ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\"\n  ), meta AS (\n    SELECT count(*)::int AS \"count\",\n           (count(*) FILTER (WHERE p.status = 'PENDING'))::int AS \"pending\",\n           round(extract(epoch FROM min(p.\"datePosted\")) * 1000)::bigint AS \"trackedSince\",\n           round(extract(epoch FROM max(p.\"datePosted\")) * 1000)::bigint AS \"lastPick\"\n    FROM picks p\n    WHERE p.\"userId\" = $17 AND p.\"capperId\" = $18\n  )\n    SELECT jsonb_build_object($19::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM totals bundle_row), '[]'::jsonb), $20::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM sportTotals bundle_row), '[]'::jsonb), $21::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM tiles bundle_row), '[]'::jsonb), $22::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM firstKeys bundle_row), '[]'::jsonb), $23::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row) ORDER BY \"rn\") FROM recent bundle_row), '[]'::jsonb), $24::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row) ORDER BY \"gameTime\", \"createdAt\", id COLLATE \"C\") FROM series bundle_row), '[]'::jsonb), $25::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM meta bundle_row), '[]'::jsonb)) AS out\n  ",
    "expectLabel": null,
    "expectFlags": []
  },
  {
    "name": "Free-plan pick count, Prisma count() (prod pg_stat_statements 2026-12-14, was unlabeled)",
    "run": "53a21b5 (prod)",
    "sql": "SELECT COUNT(*) FROM (SELECT \"public\".\"picks\".\"id\" FROM \"public\".\"picks\" WHERE \"public\".\"picks\".\"userId\" = $1 OFFSET $2) AS \"sub\"",
    "expectLabel": "Pick count (plan limit)",
    "expectFlags": []
  },
  {
    "name": "Free-plan pick count, capped read (countPicksForLimit)",
    "run": "perf/pick-count-labels",
    "sql": "SELECT count(*)::int AS n FROM (SELECT 1 FROM picks WHERE \"userId\" = $1 LIMIT $2::int) c",
    "expectLabel": "Pick count (plan limit)",
    "expectFlags": []
  },
  {
    "name": "live snapshots gate (readGate; prod pg_stat_statements 2026-12-14, was unlabeled)",
    "run": "53a21b5 (prod)",
    "sql": "SELECT g.\"sportId\", g.name, g.live, g.graded FROM (\n      SELECT s.id AS \"sportId\", s.name,\n        EXISTS (SELECT $7 FROM picks p WHERE p.\"sportId\" = s.id AND p.status = $8 AND p.\"betType\" <> $9\n                  AND p.\"gameTime\" >= ($1::timestamptz AT TIME ZONE $10) AND p.\"gameTime\" <= ($2::timestamptz AT TIME ZONE $11)) AS live,\n        EXISTS (SELECT $12 FROM picks p WHERE p.\"sportId\" = s.id AND p.status IN ($13, $14, $15)\n                  AND p.\"gameTime\" >= ($3::timestamptz AT TIME ZONE $16) AND p.\"gameTime\" < ($4::timestamptz AT TIME ZONE $17) AND p.\"gradedAt\" > ($5::timestamptz AT TIME ZONE $18)) AS graded\n      FROM sports s WHERE s.name = ANY($6::text[])) g\n    WHERE g.live OR g.graded",
    "expectLabel": "Live snapshots gate (readGate)",
    "expectFlags": []
  },
  {
    "name": "live snapshots write (writeSnapshots; prod pg_stat_statements 2026-12-14, full 7,000-char text, was unlabeled)",
    "run": "53a21b5 (prod)",
    "sql": "WITH o AS (\n      SELECT md5(concat_ws(chr($43), x.sid, x.h, x.a, (floor(x.ms))::bigint::text, CASE WHEN (x.n)::text IS NULL THEN $44 ELSE $45 || (x.n)::text END, x.b, x.per, CASE WHEN (x.l)::float8::text IS NULL THEN $46 ELSE $47 || (x.l)::float8::text END, CASE WHEN x.side IS NULL THEN $48 ELSE $49 || x.side END, CASE WHEN x.d IS NULL THEN $50 ELSE $51 || x.d END)) AS k, x.code\n      FROM unnest($1::text[], $2::text[], $3::text[], $4::float8[],\n        $5::int[], $6::text[], $7::text[], $8::float8[],\n        $9::text[], $10::text[], $11::text[])\n        AS x(sid, h, a, ms, n, b, per, l, side, d, code)\n    ),\n    cand AS (\n      SELECT p.\"userId\" FROM picks p\n      WHERE p.\"sportId\" = ANY($12::text[]) AND p.status = $52 AND p.\"betType\" <> $53\n        AND p.\"gameTime\" >= ($13::timestamptz AT TIME ZONE $54) AND p.\"gameTime\" <= ($14::timestamptz AT TIME ZONE $55)\n      UNION\n      SELECT p.\"userId\" FROM picks p\n      WHERE p.\"sportId\" = ANY($15::text[]) AND p.status IN ($56, $57, $58)\n        AND p.\"gameTime\" >= ($16::timestamptz AT TIME ZONE $59) AND p.\"gameTime\" < ($17::timestamptz AT TIME ZONE $60) AND p.\"gradedAt\" > ($18::timestamptz AT TIME ZONE $61)\n    ),\n    sp AS (\n      SELECT p.\"userId\", s.name AS sport, p.units, p.odds,\n        (p.\"gameTime\" <= ($19::timestamptz AT TIME ZONE $62) AND p.\"betType\" <> $63 AND s.name = ANY($20::text[])) AS started,\n        (p.status = $64 AND p.\"betType\" <> $65 AND p.\"gameTime\" >= ($21::timestamptz AT TIME ZONE $66) AND p.\"gameTime\" <= ($22::timestamptz AT TIME ZONE $67)\n          AND (p.\"sportId\" = ANY($23::text[]) OR COALESCE(o.code = $68, $69))) AS held,\n        CASE\n          WHEN p.status <> $70 THEN $71 || p.status::text\n          WHEN p.\"betType\" = $72 OR NOT (s.name = ANY($24::text[])) THEN $73\n          ELSE COALESCE(o.code, CASE WHEN p.\"gameTime\" > ($25::timestamptz AT TIME ZONE $74) THEN $75 ELSE $76 END)\n        END AS code\n      FROM cand c\n      JOIN picks p ON p.\"userId\" = c.\"userId\" AND p.\"gameTime\" >= ($26::timestamptz AT TIME ZONE $77) AND p.\"gameTime\" < ($27::timestamptz AT TIME ZONE $78) AND p.status <> $79\n      JOIN sports s ON s.id = p.\"sportId\"\n      LEFT JOIN o ON p.status = $80 AND o.k = md5(concat_ws(chr($81), p.\"sportId\", p.\"homeTeam\", p.\"awayTeam\", (floor(extract($82 FROM p.\"gameTime\") * $83))::bigint::text, CASE WHEN (p.\"gameNumber\")::text IS NULL THEN $84 ELSE $85 || (p.\"gameNumber\")::text END, p.\"betType\"::text, p.period::text, CASE WHEN (p.line)::float8::text IS NULL THEN $86 ELSE $87 || (p.line)::float8::text END, CASE WHEN p.\"pickedSide\"::text IS NULL THEN $88 ELSE $89 || p.\"pickedSide\"::text END, CASE WHEN p.\"betDetail\" IS NULL THEN $90 ELSE $91 || p.\"betDetail\" END))\n    ),\n    ps AS (\n      SELECT x.*, floor(floor((x.net) * $92 + $93) / $94 * $95 + $96)::int AS cents FROM (\n        SELECT p.\"userId\", p.sport,\n          COALESCE(sum(p.units * (CASE WHEN p.odds > $97 THEN p.odds::float8 / $98::float8 ELSE $99::float8 / NULLIF(abs(p.odds), $100)::float8 END)) FILTER (WHERE p.code = $101 AND p.odds <> $102), $103)::float8 AS win_units,\n          COALESCE(sum(p.units) FILTER (WHERE p.code = $104), $105)::float8 AS loss_units,\n          COALESCE(sum(p.units * (CASE WHEN p.odds > $106 THEN p.odds::float8 / $107::float8 ELSE $108::float8 / NULLIF(abs(p.odds), $109)::float8 END)) FILTER (WHERE p.code IN ($110, $111) AND p.odds <> $112), $113)::float8 AS live_win,\n          COALESCE(sum(p.units) FILTER (WHERE p.code IN ($114, $115)), $116)::float8 AS live_loss,\n          (count(*) FILTER (WHERE p.code = $117))::int AS w,\n          (count(*) FILTER (WHERE p.code = $118))::int AS l,\n          (count(*) FILTER (WHERE p.code = $119))::int AS t,\n          (count(*) FILTER (WHERE p.code IN ($120, $121, $122, $123)))::int AS pending,\n          (count(*) FILTER (WHERE p.code LIKE $124))::int AS awaiting,\n          (count(*) FILTER (WHERE p.code LIKE $125))::int AS graded,\n          (count(*) FILTER (WHERE p.code IN ($126, $127, $128, $129)))::int AS movable,\n          (count(*) FILTER (WHERE p.code NOT LIKE $130 AND p.code <> $131))::int AS blocking,\n          bool_or(p.started) AS started,\n          bool_or(p.held) AS held\n        FROM sp p\n        GROUP BY p.\"userId\", p.sport\n      ) y\n      CROSS JOIN LATERAL (SELECT y.*, y.win_units - y.loss_units + y.live_win - y.live_loss AS net) x\n    ),\n    pu AS (\n      SELECT ps.\"userId\",\n        floor(floor((sum(ps.win_units) - sum(ps.loss_units) + sum(ps.live_win) - sum(ps.live_loss)) * $132 + $133) / $134 * $135 + $136)::int AS cents,\n        sum(ps.w)::int AS w, sum(ps.l)::int AS l, sum(ps.t)::int AS t, sum(ps.pending)::int AS pending,\n        sum(ps.awaiting)::int AS awaiting, sum(ps.graded)::int AS graded,\n        sum(ps.movable)::int AS movable, sum(ps.blocking)::int AS blocking, bool_or(ps.started) AS started,\n        jsonb_build_object($137, $28::int, $138, jsonb_object_agg(ps.sport, jsonb_build_array(ps.cents,ps.w,ps.l,ps.t,ps.pending,ps.awaiting,ps.graded))) AS \"bySport\"\n      FROM ps\n      GROUP BY ps.\"userId\"\n    ),\n    ins AS (\n      INSERT INTO live_snapshots (\"userId\", \"slateDate\", ts, \"netCents\", winning, losing, tied, pending, \"awaitingGrade\", graded, \"bySport\", source)\n      SELECT u.\"userId\", $29::date, (now() AT TIME ZONE $139)::timestamp(3), u.cents,\n        u.w, u.l, u.t, u.pending, u.awaiting, u.graded, u.\"bySport\",\n        CASE WHEN u.movable > $140 OR u.blocking > $141 THEN $30::smallint ELSE $31::smallint END\n      FROM pu u\n      LEFT JOIN LATERAL (\n        SELECT s.\"netCents\", s.\"awaitingGrade\", s.graded, s.\"bySport\" FROM live_snapshots s\n        WHERE s.\"userId\" = u.\"userId\" AND s.\"slateDate\" = $32::date\n        ORDER BY s.ts DESC LIMIT $142) prev ON $143\n      WHERE NOT EXISTS (\n          SELECT $144 FROM ps h\n          WHERE h.\"userId\" = u.\"userId\" AND h.held\n            AND (COALESCE((prev.\"bySport\" -> $145 -> h.sport ->> $33::int)::int, $146) + COALESCE((prev.\"bySport\" -> $147 -> h.sport ->> $34::int)::int, $148) + COALESCE((prev.\"bySport\" -> $149 -> h.sport ->> $35::int)::int, $150) + COALESCE((prev.\"bySport\" -> $151 -> h.sport ->> $36::int)::int, $152)) > $153)\n        AND ((u.movable > $154 AND u.started)\n          OR (u.movable = $155 AND u.blocking > $156 AND prev.\"netCents\" IS NOT NULL\n              AND (prev.\"netCents\", prev.\"awaitingGrade\", prev.graded) IS DISTINCT FROM (u.cents, u.awaiting, u.graded))\n          OR (u.movable = $157 AND u.blocking = $158 AND EXISTS (\n              SELECT $159 FROM live_snapshots s\n              WHERE s.\"userId\" = u.\"userId\" AND s.\"slateDate\" = $37::date AND s.source = $38\n                AND NOT EXISTS (\n                  SELECT $160 FROM live_snapshots f\n                  WHERE f.\"userId\" = u.\"userId\" AND f.\"slateDate\" = $39::date AND f.source = $40 AND f.ts >= s.ts))))\n      RETURNING source\n    )\n    SELECT (SELECT count(*) FROM pu)::int AS users,\n      (SELECT count(*) FROM ins WHERE source = $41)::int AS \"liveRows\",\n      (SELECT count(*) FROM ins WHERE source = $42)::int AS \"finalRows\"",
    "expectLabel": "Live snapshots write (writeSnapshots)",
    "expectFlags": []
  },
  {
    "name": "/dashboard summary bundle (buildDashboardBundleQuery; was an unlabeled control until 2026-12-08)",
    "run": "52a3260",
    "sql": "\n    WITH w(win, wstart, wend) AS (VALUES ($1::text, NULL::timestamp, NULL::timestamp)), totals AS (\n    SELECT\n      NULL::text AS \"capperId\",\n      w.win AS \"window\",\n      \n      count(*)::int AS \"nPicks\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\",\n      COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS \"unitsWon\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS \"unitsLost\",\n      COALESCE(sum(p.units ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\") FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS \"unitsRisked\",\n      COALESCE(bit_or(CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END) FILTER (WHERE p.status = 'WIN' AND p.odds = 0), 0)::int AS \"zeroOddsWinFlags\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    \n    WHERE p.\"userId\" = $2 \n    GROUP BY w.win\n  ), tiles AS (\n    SELECT\n      w.win AS \"window\",\n      \n      p.category AS \"category\",\n      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS \"wins\",\n      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS \"losses\",\n      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS \"pushes\"\n    FROM picks p\n    JOIN w ON (w.wstart IS NULL OR (p.\"gradedAt\" IS NOT NULL AND p.\"gameTime\" >= w.wstart AND p.\"gameTime\" < w.wend))\n    \n    WHERE p.\"userId\" = $3 \n      AND p.status IN ('WIN', 'LOSS', 'PUSH')\n      AND p.category IS NOT NULL\n      AND p.category = ANY($4::text[])\n    GROUP BY w.win,p.category\n  ), series AS (\n    WITH s AS MATERIALIZED (\n      SELECT\n        (row_number() OVER o - 1)::int AS idx,\n        round(extract(epoch FROM p.\"gameTime\") * 1000)::bigint AS t,\n        sum(CASE WHEN p.status = 'WIN' THEN COALESCE(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END), 0::float8)\n                 WHEN p.status = 'LOSS' THEN 0::float8 - p.units\n                 ELSE 0::float8 END) OVER o AS run,\n        COALESCE(bit_or(CASE WHEN p.status = 'WIN' AND p.odds = 0\n                             THEN (CASE WHEN p.units > 0 THEN 1 WHEN p.units < 0 THEN 2 ELSE 4 END)\n                             ELSE 0 END) OVER o, 0)::int AS flags\n      FROM picks p\n      WHERE p.\"userId\" = $5  AND p.status IN ('WIN', 'LOSS', 'PUSH')\n      WINDOW o AS (ORDER BY p.\"gameTime\", p.\"createdAt\", p.id COLLATE \"C\" ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)\n    ),\n    c AS MATERIALIZED (\n      SELECT s.idx, s.t, s.run, s.flags,\n             ((CASE WHEN (s.run * 100::float8) - floor((s.run * 100::float8)) >= 0.5::float8 THEN ceil((s.run * 100::float8)) ELSE floor((s.run * 100::float8)) END) / 100::float8) AS cum,\n             count(*) OVER () AS n,\n             bool_or(s.flags <> 0) OVER () AS anyflag\n      FROM s\n    ),\n    bk AS (\n      SELECT COALESCE(max(n) > $6::int AND NOT bool_or(anyflag), false) AS \"on\",\n             max(n)::int AS n,\n             ((max(n) - 2)::float8 / $7::float8) AS bs\n      FROM c\n    ),\n    -- Each interior row's bucket. Candidates b0-1..b0+1 around the analytic bucket, then the\n    -- EXACT float64 bounds decide membership, so a row JS's floor() arithmetic puts in no\n    -- bucket (or one) is treated identically here.\n    asg AS (\n      SELECT c.idx, c.cum, x.b\n      FROM c CROSS JOIN bk\n      CROSS JOIN LATERAL (\n        SELECT g AS b\n        FROM generate_series(\n          GREATEST(floor((c.idx - 1)::float8 / bk.bs)::int - 1, 0),\n          LEAST(floor((c.idx - 1)::float8 / bk.bs)::int + 1, $8::int - 1)\n        ) g\n        WHERE c.idx >= 1 + floor(g::float8 * bk.bs)::int\n          AND c.idx < 1 + floor((g + 1)::float8 * bk.bs)::int\n      ) x\n      WHERE bk.\"on\" AND c.idx >= 1 AND c.idx <= bk.n - 2\n    ),\n    ext AS (SELECT b, min(cum) AS mn, max(cum) AS mx FROM asg GROUP BY b),\n    sel AS (\n      SELECT min(a.idx) FILTER (WHERE a.cum = e.mn) AS lo_i,\n             min(a.idx) FILTER (WHERE a.cum = e.mx) AS hi_i\n      FROM asg a JOIN ext e ON e.b = a.b\n      GROUP BY a.b\n    ),\n    keep AS (\n      SELECT 0 AS idx FROM bk WHERE bk.\"on\"\n      UNION SELECT bk.n - 1 FROM bk WHERE bk.\"on\"\n      UNION SELECT lo_i FROM sel\n      UNION SELECT hi_i FROM sel\n    )\n    SELECT c.idx AS \"idx\", c.t AS \"t\", c.run AS \"run\", c.flags AS \"flags\"\n    FROM c CROSS JOIN bk\n    WHERE NOT bk.\"on\" OR c.idx IN (SELECT idx FROM keep)\n    ORDER BY c.idx\n  ), recent AS (\n    SELECT row_number() OVER (ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC)::int AS \"rn\",\n           p.id AS \"id\", p.\"awayTeam\" AS \"awayTeam\", p.\"homeTeam\" AS \"homeTeam\",\n           p.\"betDetail\" AS \"betDetail\", p.\"betType\"::text AS \"betType\", p.line AS \"line\",\n           p.status::text AS \"status\", p.units AS \"units\", c.name AS \"capperName\"\n    FROM picks p\n    JOIN cappers c ON c.id = p.\"capperId\"\n    WHERE p.\"userId\" = $9\n    ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n    LIMIT $10::int\n  ), pending AS (\n    SELECT (count(*) FILTER (WHERE p.status = 'PENDING'))::int AS \"pending\",\n           (count(*) FILTER (WHERE p.status = 'PENDING' AND p.\"gameTime\" < $11::timestamp))::int AS \"stale\"\n    FROM picks p\n    WHERE p.\"userId\" = $12\n  ), weekly AS (\n    SELECT 'posted'::text AS \"kind\", x.wk AS \"week\", count(*)::int AS \"n\",\n           0::int AS \"wins\", 0::int AS \"losses\", 0::int AS \"pushes\",\n           0::float8 AS \"unitsWon\", 0::float8 AS \"unitsLost\", 0::float8 AS \"unitsRisked\"\n    FROM (\n      SELECT floor(extract(epoch FROM p.\"datePosted\" - $13::timestamp) / $14::int)::int AS wk\n      FROM picks p\n      WHERE p.\"userId\" = $15 AND p.\"datePosted\" >= $16::timestamp AND p.\"datePosted\" < $17::timestamp\n    ) x\n    GROUP BY x.wk\n    UNION ALL\n    SELECT 'graded'::text, x.wk, count(*)::int,\n           (count(*) FILTER (WHERE x.st = 'WIN'))::int, (count(*) FILTER (WHERE x.st = 'LOSS'))::int, (count(*) FILTER (WHERE x.st = 'PUSH'))::int,\n           COALESCE(sum(x.win_units) FILTER (WHERE x.st = 'WIN' AND x.odds <> 0), 0)::float8,\n           COALESCE(sum(x.units) FILTER (WHERE x.st = 'LOSS'), 0)::float8,\n           COALESCE(sum(x.units), 0)::float8\n    FROM (\n      SELECT floor(extract(epoch FROM p.\"gameTime\" - $18::timestamp) / $19::int)::int AS wk, p.status::text AS st, p.units, p.odds, p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) AS win_units\n      FROM picks p\n      WHERE p.\"userId\" = $20 AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p.\"gameTime\" >= $21::timestamp AND p.\"gameTime\" < $22::timestamp\n    ) x\n    GROUP BY x.wk\n  ), roster AS (\n    SELECT count(*)::int AS \"count\",\n           (count(*) FILTER (WHERE c.\"createdAt\" >= $23::timestamp))::int AS \"newMonth\",\n           (SELECT jsonb_agg((SELECT count(*) FROM cappers r WHERE r.\"userId\" = $24 AND NOT r.\"isTest\" AND r.\"createdAt\" < e.t)::int ORDER BY e.k)\n            FROM (VALUES ($25::int, $26::timestamp),($27::int, $28::timestamp),($29::int, $30::timestamp),($31::int, $32::timestamp),($33::int, $34::timestamp),($35::int, $36::timestamp),($37::int, $38::timestamp),($39::int, $40::timestamp)) e(k, t)) AS \"tracked\"\n    FROM cappers c\n    WHERE c.\"userId\" = $41 AND NOT c.\"isTest\"\n  )\n    SELECT jsonb_build_object($42::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM totals bundle_row), '[]'::jsonb), $43::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM tiles bundle_row), '[]'::jsonb), $44::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row) ORDER BY idx) FROM series bundle_row), '[]'::jsonb), $45::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row) ORDER BY \"rn\") FROM recent bundle_row), '[]'::jsonb), $46::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM pending bundle_row), '[]'::jsonb), $47::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM weekly bundle_row), '[]'::jsonb), $48::text, COALESCE((SELECT jsonb_agg(to_jsonb(bundle_row)) FROM roster bundle_row), '[]'::jsonb)) AS out\n  ",
    "expectLabel": "Dashboard summary bundle",
    "expectFlags": []
  },
  {
    "name": "capper include, full row (pre-#277 board)",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"userId\", \"public\".\"cappers\".\"name\", \"public\".\"cappers\".\"photoUrl\", \"public\".\"cappers\".\"source\"::text, \"public\".\"cappers\".\"customSource\", \"public\".\"cappers\".\"notes\", \"public\".\"cappers\".\"isFavorite\", \"public\".\"cappers\".\"isTest\", \"public\".\"cappers\".\"sportSpecialization\", \"public\".\"cappers\".\"colorTag\", \"public\".\"cappers\".\"createdAt\", \"public\".\"cappers\".\"updatedAt\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"id\" IN ($1,$2) OFFSET $3",
    "expectLabel": "Capper include",
    "expectFlags": []
  },
  {
    "name": "grading sport lookup (findUnique by name)",
    "run": "52a3260",
    "sql": "SELECT \"public\".\"sports\".\"id\", \"public\".\"sports\".\"name\" FROM \"public\".\"sports\" WHERE (\"public\".\"sports\".\"name\" = $1 AND 1=1) LIMIT $2 OFFSET $3",
    "expectLabel": "Grading sport lookup",
    "expectFlags": []
  },
  {
    "name": "retired A: fetchPicksByCapper",
    "run": "b1b7874 (pre-#128)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" IN ($2,$3,$4)) OFFSET $5",
    "expectLabel": null,
    "expectFlags": [
      "RETIRED_A",
      "UNLABELED_FULL_ROW"
    ]
  },
  {
    "name": "retired B: raw getSportCategoryPanelData",
    "run": "b1b7874 (pre-#128)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" LEFT JOIN \"public\".\"sports\" AS \"j1\" ON (\"j1\".\"id\") = (\"public\".\"picks\".\"sportId\") WHERE (\"public\".\"picks\".\"userId\" = $1 AND (\"j1\".\"name\" = $2 AND (\"j1\".\"id\" IS NOT NULL))) OFFSET $3",
    "expectLabel": null,
    "expectFlags": [
      "RETIRED_B",
      "UNLABELED_FULL_ROW"
    ]
  },
  {
    "name": "retired C: getPickRowsForStats",
    "run": "b1b7874 (pre-#128)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"leagueId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"sportsbook\", \"public\".\"picks\".\"units\", \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"notes\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"gradedViaFuzzyMatch\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"categoryVersion\", \"public\".\"picks\".\"createdAt\", \"public\".\"picks\".\"updatedAt\" FROM \"public\".\"picks\" WHERE \"public\".\"picks\".\"userId\" = $1 ORDER BY \"public\".\"picks\".\"gameTime\" DESC OFFSET $2",
    "expectLabel": null,
    "expectFlags": [
      "RETIRED_C",
      "UNLABELED_FULL_ROW"
    ]
  },
  {
    "name": "session user",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"users\".\"id\", \"public\".\"users\".\"supabaseId\", \"public\".\"users\".\"email\", \"public\".\"users\".\"name\", \"public\".\"users\".\"profilePictureUrl\", \"public\".\"users\".\"themePreference\"::text, \"public\".\"users\".\"createdAt\", \"public\".\"users\".\"updatedAt\" FROM \"public\".\"users\" WHERE (\"public\".\"users\".\"supabaseId\" = $1 AND 1=1) LIMIT $2 OFFSET $3",
    "expectLabel": "Session user",
    "expectFlags": []
  },
  {
    "name": "capper roster (getCappersForUser)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"userId\", \"public\".\"cappers\".\"name\", \"public\".\"cappers\".\"photoUrl\", \"public\".\"cappers\".\"source\"::text, \"public\".\"cappers\".\"customSource\", \"public\".\"cappers\".\"notes\", \"public\".\"cappers\".\"isFavorite\", \"public\".\"cappers\".\"isTest\", \"public\".\"cappers\".\"sportSpecialization\", \"public\".\"cappers\".\"colorTag\", \"public\".\"cappers\".\"createdAt\", \"public\".\"cappers\".\"updatedAt\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"userId\" = $1 ORDER BY \"public\".\"cappers\".\"isFavorite\" DESC, \"public\".\"cappers\".\"name\" ASC OFFSET $2",
    "expectLabel": "Capper roster",
    "expectFlags": []
  },
  {
    "name": "capper include, full row (getPendingPicksForUser)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"userId\", \"public\".\"cappers\".\"name\", \"public\".\"cappers\".\"photoUrl\", \"public\".\"cappers\".\"source\"::text, \"public\".\"cappers\".\"customSource\", \"public\".\"cappers\".\"notes\", \"public\".\"cappers\".\"isFavorite\", \"public\".\"cappers\".\"isTest\", \"public\".\"cappers\".\"sportSpecialization\", \"public\".\"cappers\".\"colorTag\", \"public\".\"cappers\".\"createdAt\", \"public\".\"cappers\".\"updatedAt\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"id\" IN ($1,$2,$3,$4,$5) OFFSET $6",
    "expectLabel": "Capper include",
    "expectFlags": []
  },
  {
    "name": "capper include, projected (getPicksForGames)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"name\", \"public\".\"cappers\".\"colorTag\", \"public\".\"cappers\".\"isFavorite\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"id\" IN ($1,$2,$3) OFFSET $4",
    "expectLabel": "Capper include",
    "expectFlags": []
  },
  {
    "name": "cappers with pick counts",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"name\", COALESCE(\"aggr_selection_0_Pick\".\"_aggr_count_picks\", 0) AS \"_aggr_count_picks\" FROM \"public\".\"cappers\" LEFT JOIN (SELECT \"public\".\"picks\".\"capperId\", COUNT(*) AS \"_aggr_count_picks\" FROM \"public\".\"picks\" WHERE 1=1 GROUP BY \"public\".\"picks\".\"capperId\") AS \"aggr_selection_0_Pick\" ON (\"public\".\"cappers\".\"id\" = \"aggr_selection_0_Pick\".\"capperId\") WHERE \"public\".\"cappers\".\"userId\" = $1 ORDER BY \"public\".\"cappers\".\"name\" ASC OFFSET $2",
    "expectLabel": "Cappers with pick counts",
    "expectFlags": []
  },
  {
    "name": "capper all-time W-L",
    "run": "52f483d",
    "sql": "SELECT COUNT(*), \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"status\"::text FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" IN ($2,$3,$4) AND \"public\".\"picks\".\"status\" IN (CAST($5::text AS \"public\".\"PickStatus\"),CAST($6::text AS \"public\".\"PickStatus\"))) GROUP BY \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"status\" OFFSET $7",
    "expectLabel": "Capper all-time W-L",
    "expectFlags": []
  },
  {
    "name": "/picks final scores",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"sportKey\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameNumber\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" IN ($1,$2) AND \"public\".\"game_results\".\"gameDate\" >= $3 AND \"public\".\"game_results\".\"gameDate\" < $4) OFFSET $5",
    "expectLabel": "/picks final scores",
    "expectFlags": []
  },
  {
    "name": "day consensus (SQL)",
    "run": "52f483d",
    "sql": "\n    SELECT b.\"homeTeam\", b.\"awayTeam\", b.\"gameTime\", b.bt, b.period, b.side, count(DISTINCT b.\"capperId\")::int AS n\n    FROM (\n      SELECT p.\"capperId\", p.\"homeTeam\", p.\"awayTeam\", p.\"gameTime\", p.\"betType\"::text AS bt, p.period::text AS period, CASE\n  WHEN p.\"betType\" IN ('MONEYLINE', 'SPREAD') THEN p.\"pickedSide\"::text\n  WHEN p.\"betType\" = 'TOTAL' AND p.category LIKE '%OVER' THEN 'OVER'\n  WHEN p.\"betType\" = 'TOTAL' AND p.category LIKE '%UNDER' THEN 'UNDER'\n  WHEN p.\"betType\" = 'NRFI' AND p.category IN ('NRFI', 'YRFI') THEN p.category\nEND AS side\n      FROM picks p\n      WHERE p.\"userId\" = $1 AND p.\"gameTime\" >= $2::timestamp AND p.\"gameTime\" < $3::timestamp\n    ) b\n    WHERE b.side IS NOT NULL\n    GROUP BY b.\"homeTeam\", b.\"awayTeam\", b.\"gameTime\", b.bt, b.period, b.side\n    HAVING count(DISTINCT b.\"capperId\") >= $4\n  ",
    "expectLabel": "Day consensus",
    "expectFlags": []
  },
  {
    "name": "game results window (grading candidates)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"externalId\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"firstFiveHomeScore\", \"public\".\"game_results\".\"firstFiveAwayScore\", \"public\".\"game_results\".\"firstInningHomeScore\", \"public\".\"game_results\".\"firstInningAwayScore\", \"public\".\"game_results\".\"linescoreJson\", \"public\".\"game_results\".\"gameNumber\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"gameDate\" >= $2 AND \"public\".\"game_results\".\"gameDate\" < $3) OFFSET $4",
    "expectLabel": "Game results window",
    "expectFlags": []
  },
  {
    "name": "grading pending legs count()",
    "run": "52f483d",
    "sql": "SELECT COUNT(*) FROM (SELECT \"public\".\"legs\".\"id\" FROM \"public\".\"legs\" WHERE (\"public\".\"legs\".\"sportId\" = $1 AND \"public\".\"legs\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\") AND \"public\".\"legs\".\"gameTime\" >= $3) OFFSET $4) AS \"sub\"",
    "expectLabel": "Grading pending legs",
    "expectFlags": []
  },
  {
    "name": "final-score state (SQL)",
    "run": "52f483d",
    "sql": "\n    SELECT \"externalId\",\n           \"firstFiveHomeScore\",\n           \"firstInningHomeScore\",\n           \"homeTurnovers\",\n           \"favTeam\",\n           (\"linescoreJson\" IS NULL OR \"linescoreJson\" = 'null'::jsonb) AS \"linescoreMissing\",\n           (\"quartersJson\" IS NULL OR \"quartersJson\" = 'null'::jsonb) AS \"quartersMissing\",\n           (\"scoringPlaysJson\" IS NULL OR \"scoringPlaysJson\" = 'null'::jsonb) AS \"scoringPlaysMissing\"\n    FROM game_results\n    WHERE \"sportKey\" = $1 AND \"externalId\" = ANY($2::text[])\n  ",
    "expectLabel": "Final-score state",
    "expectFlags": []
  },
  {
    "name": "odds for tendencies (SQL)",
    "run": "52f483d",
    "sql": "\n      SELECT \n         g.ord::int AS ord,\n         g.game->'homeTeam' AS \"homeTeam\",\n         g.game->'awayTeam' AS \"awayTeam\",\n         g.game->'commenceTime' AS \"commenceTime\",\n         (SELECT COALESCE(jsonb_agg(d.pair ORDER BY d.bord, d.oord), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT ON (o.oc->'name') b.bord, o.oord, CASE WHEN jsonb_exists(o.oc, 'price') THEN jsonb_build_array(o.oc->'name', o.oc->'price') ELSE jsonb_build_array(o.oc->'name') END AS pair\n                FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.game->'bookmakers') = 'array' THEN g.game->'bookmakers' ELSE '[]'::jsonb END)) WITH ORDINALITY AS b(bk, bord)\n                CROSS JOIN LATERAL (\n                  SELECT m.mk FROM jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) WITH ORDINALITY AS m(mk, mord)\n                   WHERE m.mk->>'key' = 'h2h' ORDER BY m.mord LIMIT 1\n                ) fm\n                CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(fm.mk->'outcomes') = 'array' THEN fm.mk->'outcomes' ELSE '[]'::jsonb END)) WITH ORDINALITY AS o(oc, oord)\n               ORDER BY o.oc->'name', b.bord, o.oord\n            ) d\n         ) AS ml,\n         (SELECT jsonb_build_array(o.oc->'point')\n            FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.game->'bookmakers') = 'array' THEN g.game->'bookmakers' ELSE '[]'::jsonb END)) WITH ORDINALITY AS b(bk, bord)\n            CROSS JOIN LATERAL (\n              SELECT m.mk FROM jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) WITH ORDINALITY AS m(mk, mord)\n               WHERE m.mk->>'key' = 'totals' ORDER BY m.mord LIMIT 1\n            ) fm\n            CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(fm.mk->'outcomes') = 'array' THEN fm.mk->'outcomes' ELSE '[]'::jsonb END)) WITH ORDINALITY AS o(oc, oord)\n           WHERE jsonb_exists(o.oc, 'point')\n           ORDER BY b.bord, o.oord LIMIT 1\n         ) AS pt\n      FROM odds_snapshots s\n      CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(game, ord)\n      WHERE s.\"sportKey\" = $1\n      ORDER BY s.\"fetchDate\", g.ord",
    "expectLabel": "Odds for tendencies",
    "expectFlags": []
  },
  {
    "name": "tendency game results",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameDate\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"isPreseason\" = $2) OFFSET $3",
    "expectLabel": "Tendency game results",
    "expectFlags": []
  },
  {
    "name": "tendency upsert",
    "run": "52f483d",
    "sql": "INSERT INTO \"public\".\"team_tendencies\" (\"id\",\"sportKey\",\"teamName\",\"favWins\",\"favLosses\",\"favPushes\",\"dogWins\",\"dogLosses\",\"dogPushes\",\"overCount\",\"underCount\",\"totalPushCount\",\"sourceId\",\"scope\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,CAST($14::text AS \"public\".\"DataScope\"),$15) ON CONFLICT (\"sportKey\",\"teamName\") DO UPDATE SET \"favWins\" = $16, \"favLosses\" = $17, \"favPushes\" = $18, \"dogWins\" = $19, \"dogLosses\" = $20, \"dogPushes\" = $21, \"overCount\" = $22, \"underCount\" = $23, \"totalPushCount\" = $24, \"updatedAt\" = $25 WHERE ((\"public\".\"team_tendencies\".\"sportKey\" = $26 AND \"public\".\"team_tendencies\".\"teamName\" = $27) AND 1=1) RETURNING \"public\".\"team_tendencies\".\"id\", \"public\".\"team_tendencies\".\"sportKey\", \"public\".\"team_tendencies\".\"teamName\", \"public\".\"team_tendencies\".\"favWins\", \"public\".\"team_tendencies\".\"favLosses\", \"public\".\"team_tendencies\".\"favPushes\", \"public\".\"team_tendencies\".\"dogWins\", \"public\".\"team_tendencies\".\"dogLosses\", \"public\".\"team_tendencies\".\"dogPushes\", \"public\".\"team_tendencies\".\"overCount\", \"public\".\"team_tendencies\".\"underCount\", \"public\".\"team_tendencies\".\"totalPushCount\", \"public\".\"team_tendencies\".\"sourceId\", \"public\".\"team_tendencies\".\"scope\"::text, \"public\".\"team_tendencies\".\"updatedAt\"",
    "expectLabel": "Tendency upsert",
    "expectFlags": []
  },
  {
    "name": "tendencies by sport",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"team_tendencies\".\"id\", \"public\".\"team_tendencies\".\"sportKey\", \"public\".\"team_tendencies\".\"teamName\", \"public\".\"team_tendencies\".\"favWins\", \"public\".\"team_tendencies\".\"favLosses\", \"public\".\"team_tendencies\".\"favPushes\", \"public\".\"team_tendencies\".\"dogWins\", \"public\".\"team_tendencies\".\"dogLosses\", \"public\".\"team_tendencies\".\"dogPushes\", \"public\".\"team_tendencies\".\"overCount\", \"public\".\"team_tendencies\".\"underCount\", \"public\".\"team_tendencies\".\"totalPushCount\", \"public\".\"team_tendencies\".\"sourceId\", \"public\".\"team_tendencies\".\"scope\"::text, \"public\".\"team_tendencies\".\"updatedAt\" FROM \"public\".\"team_tendencies\" WHERE \"public\".\"team_tendencies\".\"sportKey\" = $1 OFFSET $2",
    "expectLabel": "Tendencies by sport",
    "expectFlags": []
  },
  {
    "name": "tendency history (resolveTeamTendency)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"team_tendency_snapshots\".\"id\", \"public\".\"team_tendency_snapshots\".\"sportKey\", \"public\".\"team_tendency_snapshots\".\"teamName\", \"public\".\"team_tendency_snapshots\".\"snapshotDate\", \"public\".\"team_tendency_snapshots\".\"favWins\", \"public\".\"team_tendency_snapshots\".\"favLosses\", \"public\".\"team_tendency_snapshots\".\"favPushes\", \"public\".\"team_tendency_snapshots\".\"dogWins\", \"public\".\"team_tendency_snapshots\".\"dogLosses\", \"public\".\"team_tendency_snapshots\".\"dogPushes\", \"public\".\"team_tendency_snapshots\".\"overCount\", \"public\".\"team_tendency_snapshots\".\"underCount\", \"public\".\"team_tendency_snapshots\".\"totalPushCount\", \"public\".\"team_tendency_snapshots\".\"sourceId\", \"public\".\"team_tendency_snapshots\".\"scope\"::text, \"public\".\"team_tendency_snapshots\".\"createdAt\" FROM \"public\".\"team_tendency_snapshots\" WHERE (\"public\".\"team_tendency_snapshots\".\"sportKey\" = $1 AND \"public\".\"team_tendency_snapshots\".\"teamName\" = $2) ORDER BY \"public\".\"team_tendency_snapshots\".\"snapshotDate\" ASC OFFSET $3",
    "expectLabel": "Tendency history (model)",
    "expectFlags": []
  },
  {
    "name": "game observations",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"favTeam\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"totalLine\" FROM \"public\".\"game_results\" WHERE \"public\".\"game_results\".\"sportKey\" = $1 ORDER BY \"public\".\"game_results\".\"gameDate\" ASC OFFSET $2",
    "expectLabel": "Game observations (model)",
    "expectFlags": []
  },
  {
    "name": "decay-delta persisted ids",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"decay_delta_predictions\".\"id\", \"public\".\"decay_delta_predictions\".\"gameResultId\" FROM \"public\".\"decay_delta_predictions\" WHERE (\"public\".\"decay_delta_predictions\".\"modelId\" = $1 AND \"public\".\"decay_delta_predictions\".\"gameResultId\" IS NOT NULL) OFFSET $2",
    "expectLabel": "Decay-delta persisted ids",
    "expectFlags": []
  },
  {
    "name": "team record snapshot read",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"isPreseason\" FROM \"public\".\"game_results\" WHERE \"public\".\"game_results\".\"sportKey\" = $1 OFFSET $2",
    "expectLabel": "Team record snapshot",
    "expectFlags": []
  },
  {
    "name": "team record snapshot upsert",
    "run": "52f483d",
    "sql": "INSERT INTO \"public\".\"team_record_snapshots\" (\"id\",\"sportKey\",\"teamName\",\"snapshotDate\",\"wins\",\"losses\",\"ties\",\"winPct\",\"homeWins\",\"homeLosses\",\"awayWins\",\"awayLosses\",\"last10Wins\",\"last10Losses\",\"streakType\",\"streakCount\",\"gamesInRecord\",\"sourceId\",\"scope\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,CAST($19::text AS \"public\".\"DataScope\"),$20) ON CONFLICT (\"sportKey\",\"teamName\",\"snapshotDate\") DO UPDATE SET \"sportKey\" = $21, \"teamName\" = $22, \"snapshotDate\" = $23, \"wins\" = $24, \"losses\" = $25, \"ties\" = $26, \"winPct\" = $27, \"homeWins\" = $28, \"homeLosses\" = $29, \"awayWins\" = $30, \"awayLosses\" = $31, \"last10Wins\" = $32, \"last10Losses\" = $33, \"streakType\" = $34, \"streakCount\" = $35, \"gamesInRecord\" = $36 WHERE ((\"public\".\"team_record_snapshots\".\"sportKey\" = $37 AND \"public\".\"team_record_snapshots\".\"teamName\" = $38 AND \"public\".\"team_record_snapshots\".\"snapshotDate\" = $39) AND 1=1) RETURNING \"public\".\"team_record_snapshots\".\"id\", \"public\".\"team_record_snapshots\".\"sportKey\", \"public\".\"team_record_snapshots\".\"teamName\", \"public\".\"team_record_snapshots\".\"snapshotDate\", \"public\".\"team_record_snapshots\".\"wins\", \"public\".\"team_record_snapshots\".\"losses\", \"public\".\"team_record_snapshots\".\"ties\", \"public\".\"team_record_snapshots\".\"winPct\", \"public\".\"team_record_snapshots\".\"homeWins\", \"public\".\"team_record_snapshots\".\"homeLosses\", \"public\".\"team_record_snapshots\".\"awayWins\", \"public\".\"team_record_snapshots\".\"awayLosses\", \"public\".\"team_record_snapshots\".\"last10Wins\", \"public\".\"team_record_snapshots\".\"last10Losses\", \"public\".\"team_record_snapshots\".\"streakType\", \"public\".\"team_record_snapshots\".\"streakCount\", \"public\".\"team_record_snapshots\".\"gamesInRecord\", \"public\".\"team_record_snapshots\".\"sourceId\", \"public\".\"team_record_snapshots\".\"scope\"::text, \"public\".\"team_record_snapshots\".\"createdAt\"",
    "expectLabel": "Team record snapshot",
    "expectFlags": []
  },
  {
    "name": "situational snapshot upsert",
    "run": "52f483d",
    "sql": "INSERT INTO \"public\".\"situational_rate_snapshots\" (\"id\",\"sportKey\",\"teamName\",\"questionKey\",\"snapshotDate\",\"wins\",\"total\",\"sourceId\",\"scope\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,CAST($9::text AS \"public\".\"DataScope\"),$10) ON CONFLICT (\"sportKey\",\"teamName\",\"questionKey\",\"snapshotDate\") DO UPDATE SET \"wins\" = $11, \"total\" = $12 WHERE ((\"public\".\"situational_rate_snapshots\".\"sportKey\" = $13 AND \"public\".\"situational_rate_snapshots\".\"teamName\" = $14 AND \"public\".\"situational_rate_snapshots\".\"questionKey\" = $15 AND \"public\".\"situational_rate_snapshots\".\"snapshotDate\" = $16) AND 1=1) RETURNING \"public\".\"situational_rate_snapshots\".\"id\", \"public\".\"situational_rate_snapshots\".\"sportKey\", \"public\".\"situational_rate_snapshots\".\"teamName\", \"public\".\"situational_rate_snapshots\".\"questionKey\", \"public\".\"situational_rate_snapshots\".\"snapshotDate\", \"public\".\"situational_rate_snapshots\".\"wins\", \"public\".\"situational_rate_snapshots\".\"total\", \"public\".\"situational_rate_snapshots\".\"sourceId\", \"public\".\"situational_rate_snapshots\".\"scope\"::text, \"public\".\"situational_rate_snapshots\".\"createdAt\"",
    "expectLabel": "Situational snapshot upsert",
    "expectFlags": []
  },
  {
    "name": "sport include follow-up (sports id IN)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"sports\".\"id\", \"public\".\"sports\".\"name\" FROM \"public\".\"sports\" WHERE \"public\".\"sports\".\"id\" IN ($1,$2,$3) OFFSET $4",
    "expectLabel": "Sports / leagues reference read",
    "expectFlags": []
  },
  {
    "name": "sport lookup ILIKE (getSportIdByNameInsensitive)",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"sports\".\"id\", \"public\".\"sports\".\"name\" FROM \"public\".\"sports\" WHERE \"public\".\"sports\".\"name\" ILIKE $1 LIMIT $2 OFFSET $3",
    "expectLabel": "Sport lookup (board)",
    "expectFlags": []
  },
  {
    "name": "control: odds snapshot count (SQL)",
    "run": "52f483d",
    "sql": "SELECT count(*)::int AS n FROM odds_snapshots WHERE \"sportKey\" = $1",
    "expectLabel": null,
    "expectFlags": []
  },
  {
    "name": "control: decay-delta pending games",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"favTeam\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"totalLine\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"favTeam\" IS NOT NULL AND \"public\".\"game_results\".\"totalLine\" IS NOT NULL AND 1=1) ORDER BY \"public\".\"game_results\".\"gameDate\" ASC, \"public\".\"game_results\".\"id\" ASC OFFSET $2",
    "expectLabel": null,
    "expectFlags": []
  },
  {
    "name": "control: pregame odds projection (SQL)",
    "run": "52f483d",
    "sql": "\n    SELECT \n         g.ord::int AS ord,\n         g.game->'homeTeam' AS \"homeTeam\",\n         g.game->'awayTeam' AS \"awayTeam\",\n         g.game->'commenceTime' AS \"commenceTime\",\n         (SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_exists(o.oc, 'price') THEN jsonb_build_array(o.oc->'name', o.oc->'price') ELSE jsonb_build_array(o.oc->'name') END ORDER BY o.oord), '[]'::jsonb)\n            FROM (\n              SELECT m.mk FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.game->'bookmakers') = 'array' THEN g.game->'bookmakers' ELSE '[]'::jsonb END)) WITH ORDINALITY AS b(bk, bord)\n               CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) WITH ORDINALITY AS m(mk, mord)\n               WHERE m.mk->>'key' = 'h2h' ORDER BY b.bord, m.mord LIMIT 1\n            ) fm\n            CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(fm.mk->'outcomes') = 'array' THEN fm.mk->'outcomes' ELSE '[]'::jsonb END)) WITH ORDINALITY AS o(oc, oord)\n         ) AS ml,\n         (SELECT jsonb_build_array(o.oc->'point')\n            FROM (\n              SELECT m.mk FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.game->'bookmakers') = 'array' THEN g.game->'bookmakers' ELSE '[]'::jsonb END)) WITH ORDINALITY AS b(bk, bord)\n               CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) WITH ORDINALITY AS m(mk, mord)\n               WHERE m.mk->>'key' = 'totals' ORDER BY b.bord, m.mord LIMIT 1\n            ) fm\n            CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(fm.mk->'outcomes') = 'array' THEN fm.mk->'outcomes' ELSE '[]'::jsonb END)) WITH ORDINALITY AS o(oc, oord)\n           WHERE jsonb_exists(o.oc, 'point')\n           ORDER BY o.oord LIMIT 1\n         ) AS pt\n    FROM odds_snapshots s\n    CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(game, ord)\n    WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = $2\n    ORDER BY g.ord",
    "expectLabel": null,
    "expectFlags": []
  },
  {
    "name": "NFL situational rates read",
    "run": "52f483d",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"isPreseason\", \"public\".\"game_results\".\"quartersJson\", \"public\".\"game_results\".\"scoringPlaysJson\", \"public\".\"game_results\".\"homeTurnovers\", \"public\".\"game_results\".\"awayTurnovers\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"isPreseason\" = $2 AND (\"public\".\"game_results\".\"quartersJson\" IS NOT NULL OR \"public\".\"game_results\".\"scoringPlaysJson\" IS NOT NULL OR \"public\".\"game_results\".\"homeTurnovers\" IS NOT NULL)) OFFSET $3",
    "expectLabel": "NFL situational rates read",
    "expectFlags": []
  },
  {
    "name": "tendency snapshot upsert",
    "run": "e769b64 (prod pg_stat_statements, 2026-10-19)",
    "sql": "INSERT INTO \"team_tendency_snapshots\" (\"id\",\"sportKey\",\"teamName\",\"snapshotDate\",\"favWins\",\"favLosses\",\"favPushes\",\"dogWins\",\"dogLosses\",\"dogPushes\",\"overCount\",\"underCount\",\"totalPushCount\",\"sourceId\",\"scope\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CAST($15::text AS \"DataScope\"),$16) ON CONFLICT (\"sportKey\",\"teamName\",\"snapshotDate\") DO UPDATE SET \"favWins\" = $17, \"favLosses\" = $18, \"favPushes\" = $19, \"dogWins\" = $20, \"dogLosses\" = $21, \"dogPushes\" = $22, \"overCount\" = $23, \"underCount\" = $24, \"totalPushCount\" = $25 WHERE ((\"team_tendency_snapshots\".\"sportKey\" = $26 AND \"team_tendency_snapshots\".\"teamName\" = $27 AND \"team_tendency_snapshots\".\"snapshotDate\" = $28) AND $29=$30) RETURNING \"team_tendency_snapshots\".\"id\", \"team_tendency_snapshots\".\"sportKey\", \"team_tendency_snapshots\".\"teamName\", \"team_tendency_snapshots\".\"snapshotDate\", \"team_tendency_snapshots\".\"favWins\", \"team_tendency_snapshots\".\"favLosses\", \"team_tendency_snapshots\".\"favPushes\", \"team_tendency_snapshots\".\"dogWins\", \"team_tendency_snapshots\".\"dogLosses\", \"team_tendency_snapshots\".\"dogPushes\", \"team_tendency_snapshots\".\"overCount\", \"team_tendency_snapshots\".\"underCount\", \"team_tendency_snapshots\".\"totalPushCount\", \"team_tendency_snapshots\".\"sourceId\", \"team_tendency_snapshots\".\"scope\"::text, \"team_tendency_snapshots\".\"createdAt\"",
    "expectLabel": "Tendency snapshot upsert",
    "expectFlags": []
  },
  {
    "name": "final-score upsert",
    "run": "e769b64 (prod pg_stat_statements, 2026-10-19)",
    "sql": "INSERT INTO \"game_results\" (\"id\",\"sportKey\",\"externalId\",\"homeTeam\",\"awayTeam\",\"homeScore\",\"awayScore\",\"firstFiveHomeScore\",\"firstFiveAwayScore\",\"firstInningHomeScore\",\"firstInningAwayScore\",\"homeTurnovers\",\"awayTurnovers\",\"gameNumber\",\"gameDate\",\"createdAt\",\"isPreseason\",\"favTeam\",\"totalLine\",\"lineSource\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (\"sportKey\",\"externalId\") DO UPDATE SET \"homeScore\" = $21, \"awayScore\" = $22 WHERE ((\"game_results\".\"sportKey\" = $23 AND \"game_results\".\"externalId\" = $24) AND $25=$26) RETURNING \"game_results\".\"id\", \"game_results\".\"sportKey\", \"game_results\".\"externalId\", \"game_results\".\"homeTeam\", \"game_results\".\"awayTeam\", \"game_results\".\"homeScore\", \"game_results\".\"awayScore\", \"game_results\".\"firstFiveHomeScore\", \"game_results\".\"firstFiveAwayScore\", \"game_results\".\"firstInningHomeScore\", \"game_results\".\"firstInningAwayScore\", \"game_results\".\"inningsJson\", \"game_results\".\"quartersJson\", \"game_results\".\"linescoreJson\", \"game_results\".\"scoringPlaysJson\", \"game_results\".\"homeTurnovers\", \"game_results\".\"awayTurnovers\", \"game_results\".\"gameNumber\", \"game_results\".\"gameDate\", \"game_results\".\"createdAt\", \"game_results\".\"isPreseason\", \"game_results\".\"favTeam\", \"game_results\".\"totalLine\", \"game_results\".\"lineSource\"",
    "expectLabel": "Final-score write (new/changed)",
    "expectFlags": []
  },
  {
    "name": "NFL team stat upsert",
    "run": "e769b64 (prod pg_stat_statements, 2026-10-19)",
    "sql": "INSERT INTO \"nfl_team_stat_snapshots\" (\"id\",\"gameId\",\"season\",\"week\",\"gameType\",\"gameDate\",\"team\",\"opponent\",\"homeAway\",\"completed\",\"points\",\"pointsAllowed\",\"totalYards\",\"totalYardsAllowed\",\"passingYards\",\"passingYardsAllowed\",\"rushingYards\",\"rushingYardsAllowed\",\"offensivePlays\",\"yardsPerPlay\",\"firstDowns\",\"thirdDownPct\",\"thirdDownPctAllowed\",\"timeOfPossessionSeconds\",\"turnovers\",\"takeaways\",\"turnoverMargin\",\"sacks\",\"sacksAllowed\",\"sackYardsLost\",\"penalties\",\"penaltyYards\",\"passingEpa\",\"rushingEpa\",\"receivingEpa\",\"offensiveEpa\",\"sourceId\",\"scope\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,CAST($38::text AS \"DataScope\"),$39,$40) ON CONFLICT (\"team\",\"gameId\") DO UPDATE SET \"gameId\" = $41, \"season\" = $42, \"week\" = $43, \"gameType\" = $44, \"gameDate\" = $45, \"team\" = $46, \"opponent\" = $47, \"homeAway\" = $48, \"completed\" = $49, \"points\" = $50, \"pointsAllowed\" = $51, \"totalYards\" = $52, \"totalYardsAllowed\" = $53, \"passingYards\" = $54, \"passingYardsAllowed\" = $55, \"rushingYards\" = $56, \"rushingYardsAllowed\" = $57, \"offensivePlays\" = $58, \"yardsPerPlay\" = $59, \"firstDowns\" = $60, \"thirdDownPct\" = $61, \"thirdDownPctAllowed\" = $62, \"timeOfPossessionSeconds\" = $63, \"turnovers\" = $64, \"takeaways\" = $65, \"turnoverMargin\" = $66, \"sacks\" = $67, \"sacksAllowed\" = $68, \"sackYardsLost\" = $69, \"penalties\" = $70, \"penaltyYards\" = $71, \"passingEpa\" = $72, \"rushingEpa\" = $73, \"receivingEpa\" = $74, \"offensiveEpa\" = $75, \"updatedAt\" = $76 WHERE ((\"nfl_team_stat_snapshots\".\"team\" = $77 AND \"nfl_team_stat_snapshots\".\"gameId\" = $78) AND $79=$80) RETURNING \"nfl_team_stat_snapshots\".\"id\", \"nfl_team_stat_snapshots\".\"gameId\", \"nfl_team_stat_snapshots\".\"season\", \"nfl_team_stat_snapshots\".\"week\", \"nfl_team_stat_snapshots\".\"gameType\", \"nfl_team_stat_snapshots\".\"gameDate\", \"nfl_team_stat_snapshots\".\"team\", \"nfl_team_stat_snapshots\".\"opponent\", \"nfl_team_stat_snapshots\".\"homeAway\", \"nfl_team_stat_snapshots\".\"completed\", \"nfl_team_stat_snapshots\".\"points\", \"nfl_team_stat_snapshots\".\"pointsAllowed\", \"nfl_team_stat_snapshots\".\"totalYards\", \"nfl_team_stat_snapshots\".\"totalYardsAllowed\", \"nfl_team_stat_snapshots\".\"passingYards\", \"nfl_team_stat_snapshots\".\"passingYardsAllowed\", \"nfl_team_stat_snapshots\".\"rushingYards\", \"nfl_team_stat_snapshots\".\"rushingYardsAllowed\", \"nfl_team_stat_snapshots\".\"offensivePlays\", \"nfl_team_stat_snapshots\".\"yardsPerPlay\", \"nfl_team_stat_snapshots\".\"firstDowns\", \"nfl_team_stat_snapshots\".\"thirdDownPct\", \"nfl_team_stat_snapshots\".\"thirdDownPctAllowed\", \"nfl_team_stat_snapshots\".\"timeOfPossessionSeconds\", \"nfl_team_stat_snapshots\".\"turnovers\", \"nfl_team_stat_snapshots\".\"takeaways\", \"nfl_team_stat_snapshots\".\"turnoverMargin\", \"nfl_team_stat_snapshots\".\"sacks\", \"nfl_team_stat_snapshots\".\"sacksAllowed\", \"nfl_team_stat_snapshots\".\"sackYardsLost\", \"nfl_team_stat_snapshots\".\"penalties\", \"nfl_team_stat_snapshots\".\"penaltyYards\", \"nfl_team_stat_snapshots\".\"passingEpa\", \"nfl_team_stat_snapshots\".\"rushingEpa\", \"nfl_team_stat_snapshots\".\"receivingEpa\", \"nfl_team_stat_snapshots\".\"offensiveEpa\", \"nfl_team_stat_snapshots\".\"sourceId\", \"nfl_team_stat_snapshots\".\"scope\"::text, \"nfl_team_stat_snapshots\".\"createdAt\", \"nfl_team_stat_snapshots\".\"updatedAt\"",
    "expectLabel": "NFL team stat upsert",
    "expectFlags": []
  },
  {
    "name": "capper roster, id + name (getCappersForUser, #297)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"name\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"userId\" = $1 ORDER BY \"public\".\"cappers\".\"isFavorite\" DESC, \"public\".\"cappers\".\"name\" ASC OFFSET $2",
    "expectLabel": "Capper roster",
    "expectFlags": []
  },
  {
    "name": "capper names scan (findOrCreateCapper, #297)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"name\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"userId\" = $1 OFFSET $2",
    "expectLabel": "Capper names (import / find-or-create)",
    "expectFlags": []
  },
  {
    "name": "roster cache read, NFL (readAll, #302)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nfl_roster_players\".\"id\", \"public\".\"nfl_roster_players\".\"fullName\", \"public\".\"nfl_roster_players\".\"firstName\", \"public\".\"nfl_roster_players\".\"lastName\", \"public\".\"nfl_roster_players\".\"team\", \"public\".\"nfl_roster_players\".\"position\", \"public\".\"nfl_roster_players\".\"active\", \"public\".\"nfl_roster_players\".\"espnPlayerId\" FROM \"public\".\"nfl_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster cache (grading / import recovery)",
    "expectFlags": []
  },
  {
    "name": "roster cache read, MLB (readAll, #302)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"mlb_roster_players\".\"id\", \"public\".\"mlb_roster_players\".\"fullName\", \"public\".\"mlb_roster_players\".\"firstName\", \"public\".\"mlb_roster_players\".\"lastName\", \"public\".\"mlb_roster_players\".\"team\", \"public\".\"mlb_roster_players\".\"position\", \"public\".\"mlb_roster_players\".\"active\", \"public\".\"mlb_roster_players\".\"mlbPlayerId\" FROM \"public\".\"mlb_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster cache (grading / import recovery)",
    "expectFlags": []
  },
  {
    "name": "roster cache read, NHL (readAll, #302)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nhl_roster_players\".\"id\", \"public\".\"nhl_roster_players\".\"fullName\", \"public\".\"nhl_roster_players\".\"firstName\", \"public\".\"nhl_roster_players\".\"lastName\", \"public\".\"nhl_roster_players\".\"team\", \"public\".\"nhl_roster_players\".\"position\", \"public\".\"nhl_roster_players\".\"active\", \"public\".\"nhl_roster_players\".\"espnPlayerId\" FROM \"public\".\"nhl_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster cache (grading / import recovery)",
    "expectFlags": []
  },
  {
    "name": "roster cache read, NBA (readAll, #302)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nba_roster_players\".\"id\", \"public\".\"nba_roster_players\".\"fullName\", \"public\".\"nba_roster_players\".\"firstName\", \"public\".\"nba_roster_players\".\"lastName\", \"public\".\"nba_roster_players\".\"team\", \"public\".\"nba_roster_players\".\"position\", \"public\".\"nba_roster_players\".\"active\", \"public\".\"nba_roster_players\".\"espnPlayerId\" FROM \"public\".\"nba_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster cache (grading / import recovery)",
    "expectFlags": []
  },
  {
    "name": "roster refresh diff read, NFL (readForDiff)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nfl_roster_players\".\"id\", \"public\".\"nfl_roster_players\".\"espnPlayerId\", \"public\".\"nfl_roster_players\".\"fullName\", \"public\".\"nfl_roster_players\".\"firstName\", \"public\".\"nfl_roster_players\".\"lastName\", \"public\".\"nfl_roster_players\".\"team\", \"public\".\"nfl_roster_players\".\"position\", \"public\".\"nfl_roster_players\".\"active\" FROM \"public\".\"nfl_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster refresh diff",
    "expectFlags": []
  },
  {
    "name": "roster refresh diff read, MLB (readForDiff)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"mlb_roster_players\".\"id\", \"public\".\"mlb_roster_players\".\"mlbPlayerId\", \"public\".\"mlb_roster_players\".\"fullName\", \"public\".\"mlb_roster_players\".\"firstName\", \"public\".\"mlb_roster_players\".\"lastName\", \"public\".\"mlb_roster_players\".\"team\", \"public\".\"mlb_roster_players\".\"position\", \"public\".\"mlb_roster_players\".\"active\" FROM \"public\".\"mlb_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster refresh diff",
    "expectFlags": []
  },
  {
    "name": "roster refresh diff read, NHL (readForDiff)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nhl_roster_players\".\"id\", \"public\".\"nhl_roster_players\".\"espnPlayerId\", \"public\".\"nhl_roster_players\".\"fullName\", \"public\".\"nhl_roster_players\".\"firstName\", \"public\".\"nhl_roster_players\".\"lastName\", \"public\".\"nhl_roster_players\".\"team\", \"public\".\"nhl_roster_players\".\"position\", \"public\".\"nhl_roster_players\".\"active\" FROM \"public\".\"nhl_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster refresh diff",
    "expectFlags": []
  },
  {
    "name": "roster refresh diff read, NBA (readForDiff)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nba_roster_players\".\"id\", \"public\".\"nba_roster_players\".\"espnPlayerId\", \"public\".\"nba_roster_players\".\"fullName\", \"public\".\"nba_roster_players\".\"firstName\", \"public\".\"nba_roster_players\".\"lastName\", \"public\".\"nba_roster_players\".\"team\", \"public\".\"nba_roster_players\".\"position\", \"public\".\"nba_roster_players\".\"active\" FROM \"public\".\"nba_roster_players\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Roster refresh diff",
    "expectFlags": []
  },
  {
    "name": "pick write: only the named cappers (readCappersByNormalizedNames, via insertPicksDeduped)",
    "run": "fix/db-monitor-followups",
    "sql": "\n    SELECT id, name FROM cappers\n    WHERE \"userId\" = $1\n      AND regexp_replace(lower(translate(name, $2, 'ik')), '[^a-z0-9]', '', 'g') = ANY($3::text[])",
    "expectLabel": "Capper names (targeted, pick write)",
    "expectFlags": []
  },
  {
    "name": "NFL roster names (getCachedNflRosterFullNames)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"nfl_roster_players\".\"id\", \"public\".\"nfl_roster_players\".\"fullName\" FROM \"public\".\"nfl_roster_players\" WHERE \"public\".\"nfl_roster_players\".\"active\" = $1 OFFSET $2",
    "expectLabel": "NFL roster names (bulk import)",
    "expectFlags": []
  },
  {
    "name": "tendency history batch, bounded (createTendencyHistorySource, #310)",
    "run": "aacbcd6",
    "sql": "\n    SELECT t.* FROM team_tendency_snapshots t\n    WHERE t.\"sportKey\" = $1\n      AND t.\"teamName\" = ANY($2::text[])\n      AND t.\"snapshotDate\" <= $3\n      AND t.\"snapshotDate\" >= COALESCE((\n        SELECT max(s.\"snapshotDate\") FROM team_tendency_snapshots s\n        WHERE s.\"sportKey\" = t.\"sportKey\" AND s.\"teamName\" = t.\"teamName\" AND s.\"snapshotDate\" <= $4\n      ), '')\n    ORDER BY t.\"snapshotDate\" ASC",
    "expectLabel": "Tendency history (batch)",
    "expectFlags": []
  },
  {
    "name": "/picks date range, 19 columns (getFilteredPicksForUser, #301 + playerName)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" >= $2 AND \"public\".\"picks\".\"gameTime\" < $3) ORDER BY \"public\".\"picks\".\"gameTime\" DESC OFFSET $4",
    "expectLabel": "/picks",
    "expectFlags": []
  },
  {
    "name": "/picks date range, 20 columns (getFilteredPicksForUser, #301 + playerName + enteredLive)",
    "run": "2026-11-23 enteredLive",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"enteredLive\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" >= $2 AND \"public\".\"picks\".\"gameTime\" < $3) ORDER BY \"public\".\"picks\".\"gameTime\" DESC OFFSET $4",
    "expectLabel": "/picks",
    "expectFlags": []
  },
  {
    "name": "/picks date range, 28 columns (getFilteredPicksForUser, #301 + playerName + enteredLive + EV badge)",
    "run": "2026-12-01 EV badge columns",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\", \"public\".\"picks\".\"enteredLive\", \"public\".\"picks\".\"evStatus\", \"public\".\"picks\".\"evImportPct\", \"public\".\"picks\".\"evCurrentPct\", \"public\".\"picks\".\"evFairProb\", \"public\".\"picks\".\"evSource\", \"public\".\"picks\".\"evCheckedAt\", \"public\".\"picks\".\"evSharpLine\", \"public\".\"picks\".\"evSharpOdds\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" >= $2 AND \"public\".\"picks\".\"gameTime\" < $3) ORDER BY \"public\".\"picks\".\"gameTime\" DESC OFFSET $4",
    "expectLabel": "/picks",
    "expectFlags": []
  },
  {
    "name": "grading sport lookup, id only (getSportIdByName, #311)",
    "run": "aacbcd6",
    "sql": "SELECT \"public\".\"sports\".\"id\" FROM \"public\".\"sports\" WHERE (\"public\".\"sports\".\"name\" = $1 AND 1=1) LIMIT $2 OFFSET $3",
    "expectLabel": "Grading sport lookup",
    "expectFlags": []
  },
  {
    "name": "/picks older, first click (no cursor)",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" < $2) ORDER BY \"public\".\"picks\".\"gameTime\" DESC, \"public\".\"picks\".\"id\" DESC LIMIT $3 OFFSET $4",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older, later click (cursor)",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" < $2 AND \"public\".\"picks\".\"gameTime\" <= $3 AND (\"public\".\"picks\".\"gameTime\" < $4 OR (\"public\".\"picks\".\"gameTime\" = $5 AND \"public\".\"picks\".\"id\" < $6))) ORDER BY \"public\".\"picks\".\"gameTime\" DESC, \"public\".\"picks\".\"id\" DESC LIMIT $7 OFFSET $8",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older, capper + sport + status + Total (cursor)",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" = $2 AND \"public\".\"picks\".\"sportId\" = $3 AND \"public\".\"picks\".\"status\" = CAST($4::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" < $5 AND \"public\".\"picks\".\"gameTime\" <= $6 AND (\"public\".\"picks\".\"gameTime\" < $7 OR (\"public\".\"picks\".\"gameTime\" = $8 AND \"public\".\"picks\".\"id\" < $9)) AND \"public\".\"picks\".\"betType\" = CAST($10::text AS \"public\".\"BetType\") AND \"public\".\"picks\".\"period\" <> CAST($11::text AS \"public\".\"Period\")) ORDER BY \"public\".\"picks\".\"gameTime\" DESC, \"public\".\"picks\".\"id\" DESC LIMIT $12 OFFSET $13",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older, player prop market",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" < $2 AND \"public\".\"picks\".\"betType\" = CAST($3::text AS \"public\".\"BetType\") AND (\"public\".\"picks\".\"propMarket\" = CAST($4::text AS \"public\".\"PropMarket\") OR \"public\".\"picks\".\"propMarket\" IS NULL)) ORDER BY \"public\".\"picks\".\"gameTime\" DESC, \"public\".\"picks\".\"id\" DESC LIMIT $5 OFFSET $6",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older, F5 moneyline",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"gameTime\" < $2 AND \"public\".\"picks\".\"betType\" = CAST($3::text AS \"public\".\"BetType\") AND \"public\".\"picks\".\"period\" = CAST($4::text AS \"public\".\"Period\")) ORDER BY \"public\".\"picks\".\"gameTime\" DESC, \"public\".\"picks\".\"id\" DESC LIMIT $5 OFFSET $6",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older, one row reloaded",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"units\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"gradedAt\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"category\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"id\" = $1 AND \"public\".\"picks\".\"userId\" = $2) LIMIT $3 OFFSET $4",
    "expectLabel": "/picks older",
    "expectFlags": []
  },
  {
    "name": "/picks older final scores, a window per pick day",
    "run": "3c6cb08",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"sportKey\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"gameNumber\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" IN ($1) AND ((\"public\".\"game_results\".\"gameDate\" >= $2 AND \"public\".\"game_results\".\"gameDate\" < $3) OR (\"public\".\"game_results\".\"gameDate\" >= $4 AND \"public\".\"game_results\".\"gameDate\" < $5))) OFFSET $6",
    "expectLabel": "/picks final scores",
    "expectFlags": []
  },
  {
    "name": "grading pending count() (due candidates, #B)",
    "run": "egress/grade-failure-backoff (local capture 2026-10-26)",
    "sql": "SELECT COUNT(*) FROM (SELECT \"public\".\"picks\".\"id\" FROM \"public\".\"picks\" LEFT JOIN \"public\".\"pick_grade_failures\" AS \"j1\" ON (\"j1\".\"pickId\") = (\"public\".\"picks\".\"id\") LEFT JOIN \"public\".\"pick_grade_failures\" AS \"j2\" ON (\"j2\".\"pickId\") = (\"public\".\"picks\".\"id\") WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" >= $3 AND \"public\".\"picks\".\"gameTime\" <= $4 AND ((\"j1\".\"pickId\" IS NULL) OR ((\"j2\".\"nextAttemptAt\" IS NULL OR \"j2\".\"nextAttemptAt\" <= $5) AND (\"j2\".\"pickId\" IS NOT NULL)))) OFFSET $6) AS \"sub\"",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "grading pending findMany (due candidates, projected, #B)",
    "run": "egress/grade-failure-backoff (local capture 2026-10-26)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\" FROM \"public\".\"picks\" LEFT JOIN \"public\".\"pick_grade_failures\" AS \"j1\" ON (\"j1\".\"pickId\") = (\"public\".\"picks\".\"id\") LEFT JOIN \"public\".\"pick_grade_failures\" AS \"j2\" ON (\"j2\".\"pickId\") = (\"public\".\"picks\".\"id\") WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" = CAST($2::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" >= $3 AND \"public\".\"picks\".\"gameTime\" <= $4 AND ((\"j1\".\"pickId\" IS NULL) OR ((\"j2\".\"nextAttemptAt\" IS NULL OR \"j2\".\"nextAttemptAt\" <= $5) AND (\"j2\".\"pickId\" IS NOT NULL)))) ORDER BY \"public\".\"picks\".\"gameTime\" ASC LIMIT $6 OFFSET $7",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "grading pending SQL read (due candidates, one NOT EXISTS backoff probe)",
    "run": "egress/grading-pending-slim (Prisma.Sql text, 2026-12-07)",
    "sql": "\n    SELECT p.id, p.\"userId\", p.\"gameTime\", p.\"homeTeam\", p.\"awayTeam\", p.\"betDetail\", p.\"betType\"::text AS \"betType\",\n           p.period::text AS period, p.line, p.\"pickedSide\"::text AS \"pickedSide\", p.\"gameNumber\",\n           p.\"propMarket\"::text AS \"propMarket\", p.\"playerName\"\n    FROM picks p\n    WHERE p.\"sportId\" = $1 AND p.status = 'PENDING'\n      AND p.\"gameTime\" >= $2::timestamp\n      AND p.\"gameTime\" <= $3::timestamp\n      AND p.\"betType\" <> 'MLP'\n      AND NOT EXISTS (SELECT 1 FROM pick_grade_failures f WHERE f.\"pickId\" = p.id AND f.\"nextAttemptAt\" > $4::timestamp)\n    ORDER BY p.\"gameTime\" ASC LIMIT $5\n  ",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "grading pending SQL count (overflow only)",
    "run": "egress/grading-pending-slim (Prisma.Sql text, 2026-12-07)",
    "sql": "SELECT count(*)::int AS n FROM picks p WHERE p.\"sportId\" = $1 AND p.status = 'PENDING'\n      AND p.\"gameTime\" >= $2::timestamp\n      AND p.\"gameTime\" <= $3::timestamp\n      AND p.\"betType\" <> 'MLP'\n      AND NOT EXISTS (SELECT 1 FROM pick_grade_failures f WHERE f.\"pickId\" = p.id AND f.\"nextAttemptAt\" > $4::timestamp)",
    "expectLabel": "Grading pending (sweep)",
    "expectFlags": []
  },
  {
    "name": "grading pending SQL read, finals-first gate (constants as pg_stat_statements stores them)",
    "run": "egress/finals-first (Prisma.Sql text, 2026-12-08)",
    "sql": "\n    SELECT p.id, p.\"userId\", p.\"gameTime\", p.\"homeTeam\", p.\"awayTeam\", p.\"betDetail\", p.\"betType\"::text AS \"betType\",\n           p.period::text AS period, p.line, p.\"pickedSide\"::text AS \"pickedSide\", p.\"gameNumber\",\n           p.\"propMarket\"::text AS \"propMarket\", p.\"playerName\"\n    FROM picks p\n    WHERE p.\"sportId\" = $1 AND p.status = $8\n      AND p.\"gameTime\" >= $2::timestamp\n      AND p.\"gameTime\" <= $3::timestamp\n      AND p.\"betType\" <> $9\n      AND NOT EXISTS (SELECT $10 FROM pick_grade_failures f WHERE f.\"pickId\" = p.id AND f.\"nextAttemptAt\" > $4::timestamp) AND (EXISTS (SELECT $11 FROM game_results r WHERE r.\"sportKey\" = $5\n        AND r.\"gameDate\" BETWEEN p.\"gameTime\" - interval $12 AND p.\"gameTime\" + interval $13\n        AND ((r.\"homeTeam\" = p.\"homeTeam\" AND r.\"awayTeam\" = p.\"awayTeam\")\n          OR (strpos(lower(coalesce(p.\"betDetail\", $14) || $15 || p.\"homeTeam\" || $16 || p.\"awayTeam\"), lower(coalesce(substring(r.\"homeTeam\" from $17), $18))) > $19\n              AND strpos(lower(coalesce(p.\"betDetail\", $20) || $21 || p.\"homeTeam\" || $22 || p.\"awayTeam\"), lower(coalesce(substring(r.\"awayTeam\" from $23), $24))) > $25)))\n      OR p.\"gameTime\" <= $6::timestamp)\n    ORDER BY p.\"gameTime\" ASC LIMIT $7\n  ",
    "expectLabel": "Grading pending (finals-first)",
    "expectFlags": []
  },
  {
    "name": "grading pending SQL count, finals-first gate (gradeable backlog, overflow only)",
    "run": "egress/finals-first (Prisma.Sql text, 2026-12-08)",
    "sql": "SELECT count(*)::int AS n FROM picks p WHERE p.\"sportId\" = $1 AND p.status = 'PENDING'\n      AND p.\"gameTime\" >= $2::timestamp\n      AND p.\"gameTime\" <= $3::timestamp\n      AND p.\"betType\" <> 'MLP'\n      AND NOT EXISTS (SELECT 1 FROM pick_grade_failures f WHERE f.\"pickId\" = p.id AND f.\"nextAttemptAt\" > $4::timestamp) AND (EXISTS (SELECT 1 FROM game_results r WHERE r.\"sportKey\" = $5\n        AND r.\"gameDate\" BETWEEN p.\"gameTime\" - interval '6 hours' AND p.\"gameTime\" + interval '6 hours'\n        AND ((r.\"homeTeam\" = p.\"homeTeam\" AND r.\"awayTeam\" = p.\"awayTeam\")))\n      OR p.\"gameTime\" <= $6::timestamp)",
    "expectLabel": "Grading pending (finals-first)",
    "expectFlags": []
  },
  {
    "name": "grading pending SQL read, page-load (one user's sport)",
    "run": "egress/grading-pending-slim (Prisma.Sql text, 2026-12-07)",
    "sql": "\n    SELECT p.id, p.\"userId\", p.\"gameTime\", p.\"homeTeam\", p.\"awayTeam\", p.\"betDetail\", p.\"betType\"::text AS \"betType\",\n           p.period::text AS period, p.line, p.\"pickedSide\"::text AS \"pickedSide\", p.\"gameNumber\",\n           p.\"propMarket\"::text AS \"propMarket\", p.\"playerName\"\n    FROM picks p\n    WHERE p.\"userId\" = $1 AND p.\"sportId\" = $2 AND p.status = 'PENDING'\n      AND p.\"gameTime\" >= $3::timestamp\n      AND p.\"gameTime\" <= $4::timestamp\n      AND p.\"betType\" <> 'MLP'\n      AND NOT EXISTS (SELECT 1 FROM pick_grade_failures f WHERE f.\"pickId\" = p.id AND f.\"nextAttemptAt\" > $5::timestamp)\n    \n  ",
    "expectLabel": "Grading pending (page)",
    "expectFlags": []
  },
  {
    "name": "grade-failure write (SQL, backoff)",
    "run": "egress/grade-failure-backoff (local capture 2026-10-26)",
    "sql": "\n      INSERT INTO pick_grade_failures (\"pickId\", reason, \"gameResultId\", \"finalSeenAt\", \"firstSeenAt\", \"lastSeenAt\", attempts, \"nextAttemptAt\")\n      SELECT t.pick_id, t.reason, t.game_result_id, t.final_seen_at::timestamp(3), now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', 1, now() AT TIME ZONE 'UTC'\n      FROM unnest(\n        $1::text[],\n        $2::text[],\n        $3::text[],\n        $4::text[]\n      ) AS t(pick_id, reason, game_result_id, final_seen_at)\n      JOIN picks p ON p.id = t.pick_id\n      ON CONFLICT (\"pickId\") DO UPDATE SET\n        reason = EXCLUDED.reason,\n        \"gameResultId\" = EXCLUDED.\"gameResultId\",\n        \"finalSeenAt\" = EXCLUDED.\"finalSeenAt\",\n        \"lastSeenAt\" = EXCLUDED.\"lastSeenAt\",\n        attempts = pick_grade_failures.attempts + 1,\n        \"nextAttemptAt\" = CASE\n          WHEN pick_grade_failures.attempts + 1 >= $5::int THEN $6::timestamp\n          ELSE (now() AT TIME ZONE 'UTC') + make_interval(secs => (CASE\n            WHEN pick_grade_failures.attempts + 1 < $7::int THEN 0\n            WHEN pick_grade_failures.attempts + 1 < $8::int THEN $9::int\n            ELSE $10::int\n          END)::float8)\n        END\n    ",
    "expectLabel": "Grade-failure write",
    "expectFlags": []
  },
  {
    "name": "grade-failure clear (SQL)",
    "run": "egress/grade-failure-backoff (local capture 2026-10-26)",
    "sql": "DELETE FROM pick_grade_failures WHERE \"pickId\" = ANY($1::text[])",
    "expectLabel": "Grade-failure clear (graded pick)",
    "expectFlags": []
  },
  {
    "name": "grade-failure reset (SQL)",
    "run": "egress/grade-failure-backoff (local capture 2026-10-26)",
    "sql": "\n      DELETE FROM pick_grade_failures WHERE \"pickId\" IN (\n        SELECT f.\"pickId\" FROM pick_grade_failures f\n        LEFT JOIN picks p ON p.id = f.\"pickId\"\n        WHERE f.\"gameResultId\" = ANY($1::text[])\n           OR ($2::boolean AND f.\"gameResultId\" IS NULL AND p.\"sportId\" = $3\n               AND p.\"gameTime\" >= $4::timestamp AND p.\"gameTime\" < $5::timestamp)\n      )\n    ",
    "expectLabel": "Grade-failure reset (new/changed game data)",
    "expectFlags": []
  },
  {
    "name": "capper roster, 4 columns (getCapperRoster, egress batch 2 D)",
    "run": "15525ac+D",
    "sql": "SELECT \"public\".\"cappers\".\"id\", \"public\".\"cappers\".\"name\", \"public\".\"cappers\".\"colorTag\", \"public\".\"cappers\".\"isFavorite\" FROM \"public\".\"cappers\" WHERE \"public\".\"cappers\".\"userId\" = $1 ORDER BY \"public\".\"cappers\".\"isFavorite\" DESC, \"public\".\"cappers\".\"name\" ASC OFFSET $2",
    "expectLabel": "Capper roster",
    "expectFlags": []
  },
  {
    "name": "cappers with pick counts, user-scoped raw SQL (loadCappersWithPickCounts, egress batch 2 D)",
    "run": "15525ac+D",
    "sql": "\n    SELECT c.id, c.name, COALESCE(p.n, 0)::int AS \"pickCount\"\n    FROM cappers c\n    LEFT JOIN (SELECT \"capperId\", count(*)::int AS n FROM picks WHERE \"userId\" = $1 GROUP BY \"capperId\") p\n      ON p.\"capperId\" = c.id\n    WHERE c.\"userId\" = $2\n    ORDER BY c.name ASC",
    "expectLabel": "Cappers with pick counts",
    "expectFlags": []
  },
  {
    "name": "Heavy Consensus rate, one viewer's settled markets (getHeavyConsensusRate)",
    "run": "95c88d8+per-user",
    "sql": "SELECT \"public\".\"heavy_consensus_markets\".\"id\", \"public\".\"heavy_consensus_markets\".\"userId\", \"public\".\"heavy_consensus_markets\".\"cappers\", \"public\".\"heavy_consensus_markets\".\"outcome\" FROM \"public\".\"heavy_consensus_markets\" WHERE (\"public\".\"heavy_consensus_markets\".\"userId\" = $1 AND \"public\".\"heavy_consensus_markets\".\"cappers\" >= $2 AND \"public\".\"heavy_consensus_markets\".\"outcome\" IS NOT NULL) OFFSET $3",
    "expectLabel": "Heavy Consensus rate (per user)",
    "expectFlags": []
  },
  {
    "name": "Heavy Consensus history, nightly window (loadHeavyConsensusInstances)",
    "run": "95c88d8+per-user",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"sportId\" FROM \"public\".\"picks\" LEFT JOIN \"public\".\"cappers\" AS \"j1\" ON (\"j1\".\"id\") = (\"public\".\"picks\".\"capperId\") WHERE (\"public\".\"picks\".\"period\" = CAST($1::text AS \"public\".\"Period\") AND \"public\".\"picks\".\"betType\" IN (CAST($2::text AS \"public\".\"BetType\"),CAST($3::text AS \"public\".\"BetType\"),CAST($4::text AS \"public\".\"BetType\")) AND \"public\".\"picks\".\"status\" <> CAST($5::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" < $6 AND \"public\".\"picks\".\"gameTime\" >= $7 AND (\"j1\".\"isTest\" = $8 AND (\"j1\".\"id\" IS NOT NULL))) OFFSET $9",
    "expectLabel": "Heavy Consensus history (nightly / backfill)",
    "expectFlags": []
  },
  {
    "name": "Heavy Consensus stored ids, window (recomputeHeavyConsensusMarkets)",
    "run": "95c88d8+per-user",
    "sql": "SELECT \"public\".\"heavy_consensus_markets\".\"id\", \"public\".\"heavy_consensus_markets\".\"userId\", \"public\".\"heavy_consensus_markets\".\"worldKey\" FROM \"public\".\"heavy_consensus_markets\" WHERE \"public\".\"heavy_consensus_markets\".\"gameDate\" >= $1 OFFSET $2",
    "expectLabel": "Heavy Consensus stored ids",
    "expectFlags": []
  },
  {
    "name": "Heavy Consensus upsert (recomputeHeavyConsensusMarkets)",
    "run": "95c88d8+per-user",
    "sql": "INSERT INTO \"public\".\"heavy_consensus_markets\" (\"id\",\"userId\",\"worldKey\",\"sport\",\"gameDate\",\"gameTime\",\"market\",\"heavySide\",\"cappers\",\"heavyCappers\",\"sharePct\",\"band\",\"outcome\",\"computedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (\"userId\",\"worldKey\") DO UPDATE SET \"sport\" = $15, \"gameDate\" = $16, \"gameTime\" = $17, \"market\" = $18, \"heavySide\" = $19, \"cappers\" = $20, \"heavyCappers\" = $21, \"sharePct\" = $22, \"band\" = $23, \"outcome\" = $24, \"computedAt\" = $25 WHERE ((\"public\".\"heavy_consensus_markets\".\"userId\" = $26 AND \"public\".\"heavy_consensus_markets\".\"worldKey\" = $27) AND 1=1) RETURNING \"public\".\"heavy_consensus_markets\".\"id\", \"public\".\"heavy_consensus_markets\".\"userId\", \"public\".\"heavy_consensus_markets\".\"worldKey\", \"public\".\"heavy_consensus_markets\".\"sport\", \"public\".\"heavy_consensus_markets\".\"gameDate\", \"public\".\"heavy_consensus_markets\".\"gameTime\", \"public\".\"heavy_consensus_markets\".\"market\", \"public\".\"heavy_consensus_markets\".\"heavySide\", \"public\".\"heavy_consensus_markets\".\"cappers\", \"public\".\"heavy_consensus_markets\".\"heavyCappers\", \"public\".\"heavy_consensus_markets\".\"sharePct\", \"public\".\"heavy_consensus_markets\".\"band\", \"public\".\"heavy_consensus_markets\".\"outcome\", \"public\".\"heavy_consensus_markets\".\"computedAt\"",
    "expectLabel": "Heavy Consensus upsert",
    "expectFlags": []
  },
  {
    "name": "Heavy Consensus history, all history (backfill script)",
    "run": "95c88d8+per-user",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"status\"::text, \"public\".\"picks\".\"datePosted\", \"public\".\"picks\".\"sportId\" FROM \"public\".\"picks\" LEFT JOIN \"public\".\"cappers\" AS \"j1\" ON (\"j1\".\"id\") = (\"public\".\"picks\".\"capperId\") WHERE (\"public\".\"picks\".\"period\" = CAST($1::text AS \"public\".\"Period\") AND \"public\".\"picks\".\"betType\" IN (CAST($2::text AS \"public\".\"BetType\"),CAST($3::text AS \"public\".\"BetType\"),CAST($4::text AS \"public\".\"BetType\")) AND \"public\".\"picks\".\"status\" <> CAST($5::text AS \"public\".\"PickStatus\") AND \"public\".\"picks\".\"gameTime\" < $6 AND (\"j1\".\"isTest\" = $7 AND (\"j1\".\"id\" IS NOT NULL))) OFFSET $8",
    "expectLabel": "Heavy Consensus history (manual all-history backfill)",
    "expectFlags": []
  },
  {
    "name": "getSportsWithLeagues, sports read",
    "run": "local-2026-10-27",
    "sql": "SELECT \"public\".\"sports\".\"id\", \"public\".\"sports\".\"name\" FROM \"public\".\"sports\" WHERE 1=1 ORDER BY \"public\".\"sports\".\"name\" ASC OFFSET $1",
    "expectLabel": "Sports / leagues reference read",
    "expectFlags": []
  },
  {
    "name": "getSportsWithLeagues, leagues follow-up",
    "run": "local-2026-10-27",
    "sql": "SELECT \"public\".\"leagues\".\"id\", \"public\".\"leagues\".\"name\", \"public\".\"leagues\".\"sportId\" FROM \"public\".\"leagues\" WHERE \"public\".\"leagues\".\"sportId\" IN ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) OFFSET $12",
    "expectLabel": "Sports / leagues reference read",
    "expectFlags": []
  },
  {
    "name": "prisma migrate deploy (prod DB Monitor text, 2026-10-27)",
    "run": "prod-2026-10-27",
    "sql": "SELECT * FROM \"_prisma_migrations\" ORDER BY \"started_at\" ASC",
    "expectLabel": "Migrate deploy (build-time)",
    "expectFlags": []
  },
  {
    "name": "capper merge pick read (prod DB Monitor text, 2026-10-27)",
    "run": "prod-2026-10-27",
    "sql": "SELECT \"public\".\"picks\".\"id\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" = $2) ORDER BY \"public\".\"picks\".\"id\" ASC OFFSET $3",
    "expectLabel": "Capper merge (pick read)",
    "expectFlags": []
  },
  {
    "name": "platform rates recompute (the statement buildPlatformRatesRecompute builds, whitespace collapsed)",
    "run": "pr2-builder",
    "sql": "WITH market_keys(sport, market, key) AS (VALUES ($1::text, $2::text, $3::text),($4::text, $5::text, $6::text),($7::text, $8::text, $9::text),($10::text, $11::text, $12::text),($13::text, $14::text, $15::text),($16::text, $17::text, $18::text),($19::text, $20::text, $21::text),($22::text, $23::text, $24::text),($25::text, $26::text, $27::text),($28::text, $29::text, $30::text),($31::text, $32::text, $33::text),($34::text, $35::text, $36::text),($37::text, $38::text, $39::text),($40::text, $41::text, $42::text),($43::text, $44::text, $45::text),($46::text, $47::text, $48::text),($49::text, $50::text, $51::text),($52::text, $53::text, $54::text),($55::text, $56::text, $57::text),($58::text, $59::text, $60::text),($61::text, $62::text, $63::text),($64::text, $65::text, $66::text),($67::text, $68::text, $69::text),($70::text, $71::text, $72::text),($73::text, $74::text, $75::text),($76::text, $77::text, $78::text),($79::text, $80::text, $81::text),($82::text, $83::text, $84::text),($85::text, $86::text, $87::text),($88::text, $89::text, $90::text),($91::text, $92::text, $93::text),($94::text, $95::text, $96::text),($97::text, $98::text, $99::text),($100::text, $101::text, $102::text),($103::text, $104::text, $105::text),($106::text, $107::text, $108::text),($109::text, $110::text, $111::text),($112::text, $113::text, $114::text),($115::text, $116::text, $117::text),($118::text, $119::text, $120::text),($121::text, $122::text, $123::text),($124::text, $125::text, $126::text),($127::text, $128::text, $129::text),($130::text, $131::text, $132::text),($133::text, $134::text, $135::text),($136::text, $137::text, $138::text),($139::text, $140::text, $141::text),($142::text, $143::text, $144::text),($145::text, $146::text, $147::text),($148::text, $149::text, $150::text),($151::text, $152::text, $153::text),($154::text, $155::text, $156::text),($157::text, $158::text, $159::text),($160::text, $161::text, $162::text),($163::text, $164::text, $165::text),($166::text, $167::text, $168::text),($169::text, $170::text, $171::text),($172::text, $173::text, $174::text),($175::text, $176::text, $177::text),($178::text, $179::text, $180::text)), agg AS ( SELECT s.name AS league, p.\"betType\"::text AS \"betType\", COALESCE(m.key, p.category) AS key, (count(*) FILTER (WHERE p.status = 'WIN'))::int AS wins, (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS losses, COALESCE(round(sum(x.be), 4), 0)::float8 AS \"impliedSum\", (count(x.be))::int AS priced FROM picks p JOIN sports s ON s.id = p.\"sportId\" LEFT JOIN market_keys m ON p.\"betType\" = 'PLAYER_PROP' AND m.sport = upper(s.name) AND m.market = p.\"propMarket\"::text CROSS JOIN LATERAL (SELECT CASE WHEN p.\"oddsSource\"::text = 'DEFAULTED' OR abs(p.odds) < 100 THEN NULL WHEN p.\"oddsSource\" IS NOT NULL OR p.odds <> -110 OR p.\"betType\"::text IN ('SPREAD', 'TOTAL') THEN CASE WHEN p.odds > 0 THEN 100.0 / (p.odds + 100) ELSE (-p.odds)::numeric / (-p.odds + 100) END ELSE NULL END AS be) x WHERE p.status IN ('WIN', 'LOSS') AND COALESCE(m.key, p.category) IS NOT NULL GROUP BY 1, 2, 3 ), up AS ( INSERT INTO platform_category_rates (id, league, \"betType\", key, wins, losses, \"impliedSum\", priced, \"computedAt\") SELECT gen_random_uuid()::text, league, \"betType\", key, wins, losses, \"impliedSum\", priced, now() FROM agg ON CONFLICT (league, \"betType\", key) DO UPDATE SET wins = EXCLUDED.wins, losses = EXCLUDED.losses, \"impliedSum\" = EXCLUDED.\"impliedSum\", priced = EXCLUDED.priced, \"computedAt\" = EXCLUDED.\"computedAt\" RETURNING id ), gone AS ( DELETE FROM platform_category_rates WHERE id NOT IN (SELECT id FROM up) RETURNING id ) SELECT (SELECT count(*) FROM up)::int AS written, (SELECT count(*) FROM gone)::int AS removed",
    "expectLabel": "Platform rates recompute",
    "expectFlags": []
  },
  {
    "name": "platform rates read (getPlatformCategoryRates)",
    "run": "pr4-capture",
    "sql": "SELECT \"public\".\"platform_category_rates\".\"id\", \"public\".\"platform_category_rates\".\"league\", \"public\".\"platform_category_rates\".\"betType\", \"public\".\"platform_category_rates\".\"key\", \"public\".\"platform_category_rates\".\"wins\", \"public\".\"platform_category_rates\".\"losses\", \"public\".\"platform_category_rates\".\"impliedSum\", \"public\".\"platform_category_rates\".\"priced\" FROM \"public\".\"platform_category_rates\" WHERE 1=1 OFFSET $1",
    "expectLabel": "Platform rates read",
    "expectFlags": []
  },
  {
    "name": "DB Monitor self-read of pg_stat_statements (readCurrent)",
    "run": "stub-capture-2026-11-16 (prod text differs only by pg_stat_statements swapping the two NOT LIKE literals for $n)",
    "sql": "SELECT s.queryid::text AS queryid,\n           s.calls::float8 AS calls,\n           s.rows::float8 AS rows,\n           CASE WHEN b.queryid IS NULL THEN s.query END AS query\n    FROM extensions.pg_stat_statements s\n    LEFT JOIN query_stat_baselines b ON b.queryid = s.queryid::text\n    WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())\n      AND s.queryid IS NOT NULL\n      AND s.query ~ $1\n      AND s.query NOT LIKE '%query_stat_baselines%'\n      AND s.query NOT LIKE '%query_stat_daily%'",
    "expectLabel": "DB Monitor: self-read (pg_stat_statements)",
    "expectFlags": []
  },
  {
    "name": "DB Monitor self-write, baseline upsert (runQueryStatSnapshot)",
    "run": "stub-capture-2026-11-16 (text identical to prod pg_stat_statements)",
    "sql": "INSERT INTO query_stat_baselines (queryid, label, calls, rows, \"updatedAt\")\n            SELECT * FROM unnest($1::text[], $2::text[], $3::float8[]::bigint[], $4::float8[]::bigint[], $5::timestamp[])\n            ON CONFLICT (queryid) DO UPDATE SET label = EXCLUDED.label, calls = EXCLUDED.calls, rows = EXCLUDED.rows, \"updatedAt\" = EXCLUDED.\"updatedAt\"",
    "expectLabel": "DB Monitor: self-write (baseline update)",
    "expectFlags": []
  },
  {
    "name": "DB Monitor self-read of the baselines (readBaselines)",
    "run": "stub-capture-2026-11-16 (text identical to prod pg_stat_statements)",
    "sql": "SELECT queryid, label, calls::float8 AS calls, rows::float8 AS rows FROM query_stat_baselines",
    "expectLabel": "DB Monitor: self-read (baselines)",
    "expectFlags": []
  },
  {
    "name": "recent swings, stored lines (readStoredLines)",
    "run": "stub-capture-2026-11-16",
    "sql": "SELECT s.\"fetchDate\",\n           g.elem->>'id' AS \"eventId\",\n           g.elem->>'homeTeam' AS \"homeTeam\",\n           g.elem->>'awayTeam' AS \"awayTeam\",\n           g.elem->>'commenceTime' AS \"commenceTime\",\n           sp.point AS \"homeSpread\", sp.last_update AS \"spreadUpdatedAt\",\n           tt.point AS total, tt.last_update AS \"totalUpdatedAt\"\n    FROM odds_snapshots s\n    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END) AS g(elem)\n    JOIN unnest($1::text[], $2::text[]) AS w(h, a)\n      ON btrim(regexp_replace(replace(translate(lower(g.elem->>'homeTeam'), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), '.', ''), '\\s+', ' ', 'g')) = w.h AND btrim(regexp_replace(replace(translate(lower(g.elem->>'awayTeam'), 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), '.', ''), '\\s+', ' ', 'g')) = w.a\n    LEFT JOIN LATERAL (\n      SELECT (o->>'point')::float8 AS point, m->>'last_update' AS last_update\n      FROM jsonb_path_query(g.elem, '$.bookmakers[*]') WITH ORDINALITY AS b(bk, ord)\n      CROSS JOIN LATERAL jsonb_path_query(b.bk, '$.markets[*] ? (@.key == \"spreads\")') AS m\n      CROSS JOIN LATERAL jsonb_path_query(m, '$.outcomes[*]') AS o\n      WHERE o->>'name' = g.elem->>'homeTeam' AND o->>'point' IS NOT NULL\n      ORDER BY (b.bk->>'key' = 'fanduel') DESC, b.ord\n      LIMIT 1\n    ) sp ON true\n    LEFT JOIN LATERAL (\n      SELECT (o->>'point')::float8 AS point, m->>'last_update' AS last_update\n      FROM jsonb_path_query(g.elem, '$.bookmakers[*]') WITH ORDINALITY AS b(bk, ord)\n      CROSS JOIN LATERAL jsonb_path_query(b.bk, '$.markets[*] ? (@.key == \"totals\")') AS m\n      CROSS JOIN LATERAL jsonb_path_query(m, '$.outcomes[*]') AS o\n      WHERE o->>'name' = 'Over' AND o->>'point' IS NOT NULL\n      ORDER BY (b.bk->>'key' = 'fanduel') DESC, b.ord\n      LIMIT 1\n    ) tt ON true\n    WHERE s.\"sportKey\" = $3 AND s.\"fetchDate\" >= $4 AND s.\"fetchDate\" <= $5\n      AND (sp.point IS NOT NULL OR tt.point IS NOT NULL)",
    "expectLabel": "Recent swings (stored lines)",
    "expectFlags": []
  },
  {
    "name": "game results pool, one +-6 h window (shared grading pool)",
    "run": "fix/grading-shared-pool (local capture 2026-11-30)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"createdAt\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"externalId\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"firstFiveHomeScore\", \"public\".\"game_results\".\"firstFiveAwayScore\", \"public\".\"game_results\".\"firstInningHomeScore\", \"public\".\"game_results\".\"firstInningAwayScore\", \"public\".\"game_results\".\"gameNumber\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"gameDate\" >= $2 AND \"public\".\"game_results\".\"gameDate\" <= $3) OFFSET $4",
    "expectLabel": "Game results window",
    "expectFlags": []
  },
  {
    "name": "game results pool, two +-6 h windows (shared grading pool)",
    "run": "fix/grading-shared-pool (local capture 2026-11-30)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"createdAt\", \"public\".\"game_results\".\"gameDate\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"externalId\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"firstFiveHomeScore\", \"public\".\"game_results\".\"firstFiveAwayScore\", \"public\".\"game_results\".\"firstInningHomeScore\", \"public\".\"game_results\".\"firstInningAwayScore\", \"public\".\"game_results\".\"gameNumber\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND ((\"public\".\"game_results\".\"gameDate\" >= $2 AND \"public\".\"game_results\".\"gameDate\" <= $3) OR (\"public\".\"game_results\".\"gameDate\" >= $4 AND \"public\".\"game_results\".\"gameDate\" <= $5))) OFFSET $6",
    "expectLabel": "Game results window",
    "expectFlags": []
  },
  {
    "name": "game results linescore by id (shared grading pool)",
    "run": "fix/grading-shared-pool (local capture 2026-11-30)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"linescoreJson\" FROM \"public\".\"game_results\" WHERE \"public\".\"game_results\".\"id\" IN ($1) OFFSET $2",
    "expectLabel": "Game results linescore by id",
    "expectFlags": []
  },
  {
    "name": "zone model game results (removed in #398)",
    "run": "52f483d (same text as prod pg_stat_statements queryid 3888080139516898880)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"homeTeam\", \"public\".\"game_results\".\"awayTeam\", \"public\".\"game_results\".\"homeScore\", \"public\".\"game_results\".\"awayScore\", \"public\".\"game_results\".\"favTeam\", \"public\".\"game_results\".\"totalLine\", \"public\".\"game_results\".\"gameDate\" FROM \"public\".\"game_results\" WHERE \"public\".\"game_results\".\"sportKey\" = $1 OFFSET $2",
    "expectLabel": "Zone model game results (removed feature)",
    "expectFlags": []
  },
  {
    "name": "fuzzy gate: last OK grade-picks run",
    "run": "fix/grading-fuzzy-gate (local capture 2026-12-01)",
    "sql": "SELECT \"public\".\"cron_runs\".\"id\", \"public\".\"cron_runs\".\"startedAt\" FROM \"public\".\"cron_runs\" WHERE (\"public\".\"cron_runs\".\"name\" = $1 AND \"public\".\"cron_runs\".\"status\" = CAST($2::text AS \"public\".\"CronRunStatus\") AND \"public\".\"cron_runs\".\"startedAt\" < $3) ORDER BY \"public\".\"cron_runs\".\"startedAt\" DESC LIMIT $4 OFFSET $5",
    "expectLabel": "Fuzzy gate: last OK run",
    "expectFlags": []
  },
  {
    "name": "fuzzy gate: finals stored since the last run",
    "run": "fix/grading-fuzzy-gate (local capture 2026-12-01)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"gameDate\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"createdAt\" >= $2 AND \"public\".\"game_results\".\"gameDate\" >= $3) OFFSET $4",
    "expectLabel": "Fuzzy gate: new finals",
    "expectFlags": []
  },
  {
    "name": "fuzzy grading, gated (narrow select, two +-6 h windows)",
    "run": "fix/grading-fuzzy-gate (local capture 2026-12-01)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"status\"::text FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" IN (CAST($2::text AS \"public\".\"PickStatus\"),CAST($3::text AS \"public\".\"PickStatus\"),CAST($4::text AS \"public\".\"PickStatus\")) AND \"public\".\"picks\".\"gradedViaFuzzyMatch\" = $5 AND \"public\".\"picks\".\"gameTime\" >= $6 AND ((\"public\".\"picks\".\"gameTime\" >= $7 AND \"public\".\"picks\".\"gameTime\" <= $8) OR (\"public\".\"picks\".\"gameTime\" >= $9 AND \"public\".\"picks\".\"gameTime\" <= $10))) ORDER BY \"public\".\"picks\".\"gameTime\" DESC LIMIT $11 OFFSET $12",
    "expectLabel": "Fuzzy grading",
    "expectFlags": []
  },
  {
    "name": "fuzzy grading, daily sweep (narrow select)",
    "run": "fix/grading-fuzzy-gate (local capture 2026-12-01)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"userId\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"status\"::text FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"sportId\" = $1 AND \"public\".\"picks\".\"status\" IN (CAST($2::text AS \"public\".\"PickStatus\"),CAST($3::text AS \"public\".\"PickStatus\"),CAST($4::text AS \"public\".\"PickStatus\")) AND \"public\".\"picks\".\"gradedViaFuzzyMatch\" = $5 AND \"public\".\"picks\".\"gameTime\" >= $6) ORDER BY \"public\".\"picks\".\"gameTime\" DESC LIMIT $7 OFFSET $8",
    "expectLabel": "Fuzzy grading",
    "expectFlags": []
  },
  {
    "name": "game results by externalId (fuzzy gate: in-run corrections)",
    "run": "fix/grading-fuzzy-gate (local capture 2026-12-01)",
    "sql": "SELECT \"public\".\"game_results\".\"id\", \"public\".\"game_results\".\"gameDate\" FROM \"public\".\"game_results\" WHERE (\"public\".\"game_results\".\"sportKey\" = $1 AND \"public\".\"game_results\".\"externalId\" IN ($2,$3)) OFFSET $4",
    "expectLabel": "Game results by externalId",
    "expectFlags": []
  },
  {
    "name": "odds snapshot full row (findUnique, no select)",
    "run": "prod pg_stat_statements 2026-12-01 (queryid -2241903066622091536)",
    "sql": "SELECT \"public\".\"odds_snapshots\".\"id\", \"public\".\"odds_snapshots\".\"sportKey\", \"public\".\"odds_snapshots\".\"fetchDate\", \"public\".\"odds_snapshots\".\"data\", \"public\".\"odds_snapshots\".\"createdAt\" FROM \"public\".\"odds_snapshots\" WHERE ((\"public\".\"odds_snapshots\".\"sportKey\" = $1 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $2) AND $5=$6) LIMIT $3 OFFSET $4",
    "expectLabel": "Odds snapshot full row",
    "expectFlags": []
  },
  {
    "name": "odds events batch read (import hydration, matched games only)",
    "run": "hand-built from readOddsEvents' Prisma.sql text (odds-projections.ts), kind 'batch'",
    "sql": "SELECT /* odds-events:batch */ g.ord::int AS ord, g.elem AS game\n      FROM odds_snapshots s\n      CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(elem, ord)\n      WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = $2 AND g.elem->>'id' = ANY($3::text[])\n      ORDER BY g.ord",
    "expectLabel": "Odds events batch read",
    "expectFlags": []
  },
  {
    "name": "odds events fallback read (one game the batch did not carry)",
    "run": "hand-built from readOddsEvents' Prisma.sql text (odds-projections.ts), kind 'fallback'",
    "sql": "SELECT /* odds-events:fallback */ g.ord::int AS ord, g.elem AS game\n      FROM odds_snapshots s\n      CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(elem, ord)\n      WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = $2 AND g.elem->>'id' IN (SELECT unnest($3::text[]))\n      ORDER BY g.ord",
    "expectLabel": "Odds events fallback read",
    "expectFlags": []
  },
  {
    "name": "odds event summaries (prop seed without games in memory)",
    "run": "hand-built from readOddsEventSummaries' Prisma.sql text (odds-projections.ts)",
    "sql": "SELECT /* odds-event-summaries */ COALESCE(\n             (SELECT jsonb_agg(\n                       jsonb_build_object(\n                         'id', g.elem->'id', 'sportKey', g.elem->'sportKey', 'homeTeam', g.elem->'homeTeam',\n                         'awayTeam', g.elem->'awayTeam', 'commenceTime', g.elem->'commenceTime',\n                         'marketKeys', (SELECT COALESCE(jsonb_agg(DISTINCT m.mk->>'key'), '[]'::jsonb)\n                                          FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.elem->'bookmakers') = 'array' THEN g.elem->'bookmakers' ELSE '[]'::jsonb END)) AS b(bk)\n                                          CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) AS m(mk)))\n                       ORDER BY g.ord)\n                FROM jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(elem, ord)),\n             '[]'::jsonb) AS games\n    FROM odds_snapshots s\n    WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = $2",
    "expectLabel": "Odds event summaries (prop seeds)",
    "expectFlags": []
  },
  {
    "name": "odds prop merge (seed write-back, merged in Postgres)",
    "run": "hand-built from mergeOddsEventBookmakers' Prisma.sql text (odds-projections.ts); the SET expression (mergedEventBookmakersSql, ~4 KB) shortened to its outer COALESCE",
    "sql": "WITH u AS (SELECT $1::jsonb AS upd)\n    UPDATE odds_snapshots s /* odds-event-merge */\n       SET data = COALESCE(\n    (SELECT jsonb_agg(\n              CASE WHEN (SELECT upd FROM u) -> (g.elem->>'id') IS NOT NULL THEN g.elem ELSE g.elem END\n              ORDER BY g.ord)\n       FROM jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(elem, ord)),\n    '[]'::jsonb)\n     WHERE s.\"sportKey\" = $2 AND s.\"fetchDate\" = $3 AND jsonb_typeof(s.data) = 'array'\n    RETURNING s.id",
    "expectLabel": "Odds prop merge (write)",
    "expectFlags": []
  },
  {
    "name": "odds seed check, batched full rows (refresh-odds before 2026-12-03)",
    "run": "prod pg_stat_statements 2026-12-03 (queryid 1508539469114665068)",
    "sql": "SELECT \"public\".\"odds_snapshots\".\"id\", \"public\".\"odds_snapshots\".\"sportKey\", \"public\".\"odds_snapshots\".\"fetchDate\", \"public\".\"odds_snapshots\".\"data\", \"public\".\"odds_snapshots\".\"createdAt\" FROM \"public\".\"odds_snapshots\" WHERE ((\"public\".\"odds_snapshots\".\"sportKey\" = $1 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $2) OR (\"public\".\"odds_snapshots\".\"sportKey\" = $3 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $4)) OFFSET $5",
    "expectLabel": "Odds seed check (refresh-odds, batched)",
    "expectFlags": []
  },
  {
    "name": "odds seed check, batched select { id } (refresh-odds from 2026-12-03)",
    "run": "the batch Prisma sends for concurrent findUnique({ select: { id: true } }): id plus the key fields, three pairs",
    "sql": "SELECT \"public\".\"odds_snapshots\".\"id\", \"public\".\"odds_snapshots\".\"sportKey\", \"public\".\"odds_snapshots\".\"fetchDate\" FROM \"public\".\"odds_snapshots\" WHERE ((\"public\".\"odds_snapshots\".\"sportKey\" = $1 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $2) OR (\"public\".\"odds_snapshots\".\"sportKey\" = $3 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $4) OR (\"public\".\"odds_snapshots\".\"sportKey\" = $5 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $6)) OFFSET $7",
    "expectLabel": "Odds seed check (refresh-odds, batched)",
    "expectFlags": []
  },
  {
    "name": "odds snapshot createdAt check, batched (fresh-odds readSnapshotAt)",
    "run": "prod pg_stat_statements 2026-12-03 (queryid -3685849206889288735)",
    "sql": "SELECT \"public\".\"odds_snapshots\".\"id\", \"public\".\"odds_snapshots\".\"createdAt\", \"public\".\"odds_snapshots\".\"sportKey\", \"public\".\"odds_snapshots\".\"fetchDate\" FROM \"public\".\"odds_snapshots\" WHERE ((\"public\".\"odds_snapshots\".\"sportKey\" = $1 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $2) OR (\"public\".\"odds_snapshots\".\"sportKey\" = $3 AND \"public\".\"odds_snapshots\".\"fetchDate\" = $4)) OFFSET $5",
    "expectLabel": "Odds snapshot createdAt check (fresh-odds, batched)",
    "expectFlags": []
  },
  {
    "name": "category panel, chip-set ANY variant",
    "run": "prod pg_stat_statements 2026-12-01 (queryid -7192412446929424864)",
    "sql": "WITH g AS (\n      SELECT\n        p.\"capperId\" AS cid,\n        p.category AS cat,\n        (count(*) FILTER (WHERE p.status = $6))::int AS w,\n        (count(*) FILTER (WHERE p.status = $7))::int AS l,\n        (count(*) FILTER (WHERE p.status = $8))::int AS pu,\n        min((lpad(round(extract($9 FROM p.\"createdAt\") * $10)::bigint::text, $11, $12) || p.id) COLLATE \"C\") AS k\n      FROM picks p\n      WHERE p.\"userId\" = $1 AND p.category = ANY($2::text[])\n        AND p.\"sportId\" IN (SELECT id FROM sports WHERE name = $3)\n      GROUP BY p.\"capperId\", p.category\n    ),\n    r AS (\n      SELECT g.*,\n        (sum(w) OVER (PARTITION BY cat))::int AS cw,\n        (sum(l) OVER (PARTITION BY cat))::int AS cl,\n        (sum(pu) OVER (PARTITION BY cat))::int AS cpu,\n        row_number() OVER (\n          PARTITION BY cat\n          ORDER BY (w + l + pu >= $4) DESC,\n                   CASE WHEN w + l > $13 THEN (w::float8 / (w + l)::float8) * $14 ELSE $15 END DESC,\n                   k\n        ) AS rk\n      FROM g\n    )\n    SELECT cid AS \"capperId\", cat AS \"category\", w AS \"wins\", l AS \"losses\", pu AS \"pushes\", k AS \"firstAnyKey\",\n           cw AS \"categoryWins\", cl AS \"categoryLosses\", cpu AS \"categoryPushes\"\n    FROM r WHERE rk <= $5",
    "expectLabel": "Category panel (chip-set ANY)",
    "expectFlags": []
  },
  {
    "name": "odds_api_usage_log count (persistOddsApiUsage)",
    "run": "prod pg_stat_statements 2026-12-01 (queryid 7652959396970188893)",
    "sql": "SELECT COUNT(*) FROM (SELECT \"public\".\"odds_api_usage_log\".\"id\" FROM \"public\".\"odds_api_usage_log\" WHERE \"public\".\"odds_api_usage_log\".\"pollTimestamp\" >= $1 OFFSET $2) AS \"sub\"",
    "expectLabel": "Odds API usage count",
    "expectFlags": []
  },
  {
    "name": "grading status UPDATE (PENDING guard)",
    "run": "prod pg_stat_statements 2026-12-01 (queryid 2716807141669262452)",
    "sql": "UPDATE \"public\".\"picks\" SET \"status\" = CAST($1::text AS \"public\".\"PickStatus\"), \"gradedAt\" = $2, \"gradedViaFuzzyMatch\" = $3, \"updatedAt\" = $4 WHERE (\"public\".\"picks\".\"id\" = $5 AND \"public\".\"picks\".\"status\" = CAST($6::text AS \"public\".\"PickStatus\"))",
    "expectLabel": "Grading status write",
    "expectFlags": []
  },
  {
    "name": "uniqueKey UPDATE (writeKey)",
    "run": "prod pg_stat_statements 2026-12-01 (queryid 6301956776830969837)",
    "sql": "UPDATE picks SET \"uniqueKey\" = $1 WHERE id = $2 AND \"uniqueKey\" IS DISTINCT FROM $3",
    "expectLabel": "Pick uniqueKey write",
    "expectFlags": []
  },
  {
    "name": "uniqueKey backfill cursor read",
    "run": "prod pg_stat_statements 2026-12-01 (queryid 6314704904842130817)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"gameNumber\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"category\", \"public\".\"picks\".\"line\", \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\", \"public\".\"picks\".\"uniqueKey\" FROM \"public\".\"picks\" WHERE \"public\".\"picks\".\"id\" > $1 ORDER BY \"public\".\"picks\".\"id\" ASC LIMIT $2 OFFSET $3",
    "expectLabel": "Pick uniqueKey backfill (cursor read)",
    "expectFlags": []
  },
  {
    "name": "legs fuzzy-regrade read",
    "run": "prod pg_stat_statements 2026-12-01 (queryid -1727222206798834264)",
    "sql": "SELECT \"public\".\"legs\".\"id\", \"public\".\"legs\".\"parlayBetId\", \"public\".\"legs\".\"legIndex\", \"public\".\"legs\".\"sportId\", \"public\".\"legs\".\"leagueId\", \"public\".\"legs\".\"homeTeam\", \"public\".\"legs\".\"awayTeam\", \"public\".\"legs\".\"betType\"::text, \"public\".\"legs\".\"betDetail\", \"public\".\"legs\".\"odds\", \"public\".\"legs\".\"line\", \"public\".\"legs\".\"period\"::text, \"public\".\"legs\".\"gameTime\", \"public\".\"legs\".\"status\"::text, \"public\".\"legs\".\"gradedAt\", \"public\".\"legs\".\"gradedViaFuzzyMatch\", \"public\".\"legs\".\"createdAt\", \"public\".\"legs\".\"updatedAt\" FROM \"public\".\"legs\" LEFT JOIN \"public\".\"sports\" AS \"j1\" ON (\"j1\".\"id\") = (\"public\".\"legs\".\"sportId\") WHERE ((\"j1\".\"id\" = $1 AND (\"j1\".\"id\" IS NOT NULL)) AND \"public\".\"legs\".\"status\" IN (CAST($2::text AS \"public\".\"PickStatus\"),CAST($3::text AS \"public\".\"PickStatus\"),CAST($4::text AS \"public\".\"PickStatus\")) AND \"public\".\"legs\".\"gradedViaFuzzyMatch\" = $5 AND \"public\".\"legs\".\"gameTime\" >= $6) ORDER BY \"public\".\"legs\".\"gameTime\" DESC LIMIT $7 OFFSET $8",
    "expectLabel": "Fuzzy regrade legs",
    "expectFlags": []
  },
  {
    "name": "Market Pulse rows (livePulseRowsQuery)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -4383135479283435743)",
    "sql": "SELECT p.id, p.units, p.odds, p.status::text AS status, p.\"gameTime\", CASE WHEN p.status = $4 THEN p.\"betType\"::text END AS \"betType\", CASE WHEN p.status = $5 THEN p.\"betDetail\" END AS \"betDetail\", CASE WHEN p.status = $6 THEN p.line END AS line, CASE WHEN p.status = $7 THEN p.period::text END AS period, CASE WHEN p.status = $8 THEN p.\"pickedSide\"::text END AS \"pickedSide\", CASE WHEN p.status = $9 THEN p.\"homeTeam\" END AS \"homeTeam\", CASE WHEN p.status = $10 THEN p.\"awayTeam\" END AS \"awayTeam\", CASE WHEN p.status = $11 THEN p.\"gameNumber\" END AS \"gameNumber\", CASE WHEN p.status = $12 THEN s.name END AS \"sportName\" FROM picks p JOIN sports s ON s.id = p.\"sportId\" WHERE p.\"userId\" = $1 AND p.\"gameTime\" >= $2 AND p.\"gameTime\" < $3 AND p.status <> $13",
    "expectLabel": "Market Pulse rows",
    "expectFlags": []
  },
  {
    "name": "Pulse chart snapshots (readLiveSnapshotRows)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 4575155513146806498)",
    "sql": "SELECT floor(extract($3 FROM s.ts) * $4)::float8 AS t, s.\"netCents\" AS c FROM live_snapshots s JOIN users u ON u.id = s.\"userId\" WHERE u.\"supabaseId\" = $1 AND s.\"slateDate\" = $2::date ORDER BY s.ts",
    "expectLabel": "Pulse chart snapshots",
    "expectFlags": []
  },
  {
    "name": "capper name decisions (getCapperNameDecisions)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 24658686463537773)",
    "sql": "SELECT \"public\".\"capper_name_decisions\".\"id\", \"public\".\"capper_name_decisions\".\"rawKey\", \"public\".\"capper_name_decisions\".\"suggestedKey\", \"public\".\"capper_name_decisions\".\"decision\" FROM \"public\".\"capper_name_decisions\" WHERE \"public\".\"capper_name_decisions\".\"userId\" = $1 OFFSET $2",
    "expectLabel": "Capper name decisions",
    "expectFlags": []
  },
  {
    "name": "final-score team pairs (fetchPendingPickTeamPairs)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 5037850022312800834)",
    "sql": "SELECT DISTINCT p.\"homeTeam\", p.\"awayTeam\" FROM picks p JOIN sports s ON s.id = p.\"sportId\" WHERE s.name = $1 AND p.status = $7 AND p.\"gameTime\" >= $2 AND p.\"gameTime\" < $3 UNION -- An MLP's legs (lib/mlp.ts) are graded off these same finals: a pending MLP leg keeps its game's final too.\nSELECT l.\"homeTeam\", l.\"awayTeam\" FROM legs l JOIN sports s ON s.id = l.\"sportId\" WHERE s.name = $4 AND l.\"pickId\" IS NOT NULL AND l.status = $8 AND l.\"gameTime\" >= $5 AND l.\"gameTime\" < $6",
    "expectLabel": "Final-score team pairs",
    "expectFlags": []
  },
  {
    "name": "+EV claim T-20 (claimDuePicks)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -3063394212367851690)",
    "sql": "UPDATE \"picks\" p SET \"evT20DoneAt\" = $1 FROM \"sports\" s WHERE s.\"id\" = p.\"sportId\" AND p.\"evStatus\" IS NOT NULL AND p.\"evT2DoneAt\" IS NULL AND p.\"evT20DoneAt\" IS NULL AND p.\"status\" = $4 AND p.\"gameTime\" >= $2 AND p.\"gameTime\" <= $3 RETURNING p.\"id\", s.\"name\" AS \"sportName\", p.\"homeTeam\", p.\"awayTeam\", p.\"gameTime\", p.\"betType\"::text AS \"betType\", p.\"period\"::text AS \"period\", p.\"pickedSide\"::text AS \"pickedSide\", p.\"betDetail\", p.\"line\", p.\"odds\", p.\"evStatus\"",
    "expectLabel": "+EV claim (T-20)",
    "expectFlags": []
  },
  {
    "name": "+EV claim T-2 (claimDuePicks)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -8409789095338682788)",
    "sql": "UPDATE \"picks\" p SET \"evT2DoneAt\" = $1, \"evT20DoneAt\" = COALESCE(p.\"evT20DoneAt\", $2) FROM \"sports\" s WHERE s.\"id\" = p.\"sportId\" AND p.\"evStatus\" IS NOT NULL AND p.\"evT2DoneAt\" IS NULL AND p.\"status\" = $5 AND p.\"gameTime\" >= $3 AND p.\"gameTime\" <= $4 RETURNING p.\"id\", s.\"name\" AS \"sportName\", p.\"homeTeam\", p.\"awayTeam\", p.\"gameTime\", p.\"betType\"::text AS \"betType\", p.\"period\"::text AS \"period\", p.\"pickedSide\"::text AS \"pickedSide\", p.\"betDetail\", p.\"line\", p.\"odds\", p.\"evStatus\"",
    "expectLabel": "+EV claim (T-2)",
    "expectFlags": []
  },
  {
    "name": "+EV write-back (writeEvUpdate)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -240369832874061526)",
    "sql": "UPDATE \"picks\" SET \"evStatus\" = $1, \"evCurrentPct\" = $2, \"evFairProb\" = $3, \"evSource\" = $4, \"evSharpOdds\" = $5, \"evSharpLine\" = $6, \"evCheckedAt\" = $7, \"evClosePct\" = $8, \"evUnavailableReason\" = $9 WHERE \"id\" = $10 AND \"gameTime\" > now()",
    "expectLabel": "+EV write-back",
    "expectFlags": []
  },
  {
    "name": "feed health upsert (feedSyncUpsertSql)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -4754477526757689467; VALUES cut from 7 tuples to 2)",
    "sql": "INSERT INTO feed_syncs (feed, \"sportKey\", \"lastSuccessAt\", \"lastErrorAt\", \"lastError\", \"updatedAt\") VALUES ($1, $2, $3::timestamp, $29::timestamp, $30::text, $4::timestamp),($5, $6, $7::timestamp, $31::timestamp, $32::text, $8::timestamp) ON CONFLICT (feed, \"sportKey\") DO UPDATE SET \"lastSuccessAt\" = COALESCE(EXCLUDED.\"lastSuccessAt\", feed_syncs.\"lastSuccessAt\"), \"lastErrorAt\" = COALESCE(EXCLUDED.\"lastErrorAt\", feed_syncs.\"lastErrorAt\"), \"lastError\" = CASE WHEN EXCLUDED.\"lastErrorAt\" IS NOT NULL THEN EXCLUDED.\"lastError\" ELSE feed_syncs.\"lastError\" END, \"updatedAt\" = EXCLUDED.\"updatedAt\"",
    "expectLabel": "Feed health upsert",
    "expectFlags": []
  },
  {
    "name": "team profiles season finals (writeTeamProfiles)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 3189451606214048759)",
    "sql": "SELECT \"public\".\"team_game_lines\".\"id\", \"public\".\"team_game_lines\".\"espnEventId\", \"public\".\"team_game_lines\".\"gameDate\", \"public\".\"team_game_lines\".\"homeEspnId\", \"public\".\"team_game_lines\".\"awayEspnId\", \"public\".\"team_game_lines\".\"homeScore\", \"public\".\"team_game_lines\".\"awayScore\", \"public\".\"team_game_lines\".\"closeSpreadHome\", \"public\".\"team_game_lines\".\"closeTotal\", \"public\".\"team_game_lines\".\"closeMlHome\", \"public\".\"team_game_lines\".\"closeMlAway\" FROM \"public\".\"team_game_lines\" WHERE (\"public\".\"team_game_lines\".\"sportKey\" = $1 AND \"public\".\"team_game_lines\".\"season\" = $2 AND \"public\".\"team_game_lines\".\"seasonType\" = $3 AND \"public\".\"team_game_lines\".\"status\" = $4 AND \"public\".\"team_game_lines\".\"homeScore\" IS NOT NULL AND \"public\".\"team_game_lines\".\"awayScore\" IS NOT NULL) OFFSET $5",
    "expectLabel": "Team profiles season finals",
    "expectFlags": []
  },
  {
    "name": "My Parlays tickets (readMyParlays)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 7743512816890135491)",
    "sql": "SELECT \"public\".\"sent_parlays\".\"id\", \"public\".\"sent_parlays\".\"number\", \"public\".\"sent_parlays\".\"sentAt\", \"public\".\"sent_parlays\".\"mode\"::text FROM \"public\".\"sent_parlays\" WHERE (\"public\".\"sent_parlays\".\"userId\" = $1 AND \"public\".\"sent_parlays\".\"sentAt\" >= $2) ORDER BY \"public\".\"sent_parlays\".\"number\" DESC LIMIT $3 OFFSET $4",
    "expectLabel": "My Parlays tickets",
    "expectFlags": []
  },
  {
    "name": "My Parlays legs by ticket ids (readMyParlays, 13-id variant)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -5873340329379052576)",
    "sql": "SELECT \"public\".\"sent_parlay_legs\".\"id\", \"public\".\"sent_parlay_legs\".\"legIndex\", \"public\".\"sent_parlay_legs\".\"pickId\", \"public\".\"sent_parlay_legs\".\"eventId\", \"public\".\"sent_parlay_legs\".\"betKey\", \"public\".\"sent_parlay_legs\".\"leagueName\", \"public\".\"sent_parlay_legs\".\"homeTeam\", \"public\".\"sent_parlay_legs\".\"awayTeam\", \"public\".\"sent_parlay_legs\".\"gameTime\", \"public\".\"sent_parlay_legs\".\"betType\"::text, \"public\".\"sent_parlay_legs\".\"period\"::text, \"public\".\"sent_parlay_legs\".\"betDetail\", \"public\".\"sent_parlay_legs\".\"line\", \"public\".\"sent_parlay_legs\".\"odds\", \"public\".\"sent_parlay_legs\".\"lineAdjusted\", \"public\".\"sent_parlay_legs\".\"pickedSide\"::text, \"public\".\"sent_parlay_legs\".\"playerName\", \"public\".\"sent_parlay_legs\".\"propMarket\"::text, \"public\".\"sent_parlay_legs\".\"sentParlayId\" FROM \"public\".\"sent_parlay_legs\" WHERE \"public\".\"sent_parlay_legs\".\"sentParlayId\" IN ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ORDER BY \"public\".\"sent_parlay_legs\".\"legIndex\" ASC OFFSET $14",
    "expectLabel": "My Parlays legs",
    "expectFlags": []
  },
  {
    "name": "sent-leg grading due legs (readDueSentLegs)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 3713720169839805077)",
    "sql": "SELECT \"public\".\"sent_parlay_legs\".\"id\", \"public\".\"sent_parlay_legs\".\"gameTime\", \"public\".\"sent_parlay_legs\".\"homeTeam\", \"public\".\"sent_parlay_legs\".\"awayTeam\", \"public\".\"sent_parlay_legs\".\"leagueName\", \"public\".\"sent_parlay_legs\".\"betType\"::text, \"public\".\"sent_parlay_legs\".\"period\"::text, \"public\".\"sent_parlay_legs\".\"betDetail\", \"public\".\"sent_parlay_legs\".\"line\", \"public\".\"sent_parlay_legs\".\"lineAdjusted\", \"public\".\"sent_parlay_legs\".\"pickedSide\"::text, \"public\".\"sent_parlay_legs\".\"playerName\", \"public\".\"sent_parlay_legs\".\"propMarket\"::text FROM \"public\".\"sent_parlay_legs\" WHERE (\"public\".\"sent_parlay_legs\".\"status\" = CAST($1::text AS \"public\".\"PickStatus\") AND \"public\".\"sent_parlay_legs\".\"leagueName\" = $2 AND \"public\".\"sent_parlay_legs\".\"gameTime\" >= $3 AND \"public\".\"sent_parlay_legs\".\"gameTime\" <= $4 AND (\"public\".\"sent_parlay_legs\".\"pickId\" IS NULL OR \"public\".\"sent_parlay_legs\".\"lineAdjusted\" = $5)) ORDER BY \"public\".\"sent_parlay_legs\".\"gameTime\" ASC LIMIT $6 OFFSET $7",
    "expectLabel": "Sent-leg grading (due legs)",
    "expectFlags": []
  },
  {
    "name": "odds API usage log insert (persistOddsApiUsage)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 2628799302064558921)",
    "sql": "INSERT INTO \"public\".\"odds_api_usage_log\" (\"id\",\"sportKey\",\"pollTimestamp\",\"creditsUsed\",\"creditsRemaining\",\"requestsToday\",\"requestsMonth\",\"marketsRequested\",\"eventsRequested\",\"httpStatus\",\"caller\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING \"public\".\"odds_api_usage_log\".\"id\", \"public\".\"odds_api_usage_log\".\"sportKey\", \"public\".\"odds_api_usage_log\".\"pollTimestamp\", \"public\".\"odds_api_usage_log\".\"creditsUsed\", \"public\".\"odds_api_usage_log\".\"creditsRemaining\", \"public\".\"odds_api_usage_log\".\"requestsToday\", \"public\".\"odds_api_usage_log\".\"requestsMonth\", \"public\".\"odds_api_usage_log\".\"marketsRequested\", \"public\".\"odds_api_usage_log\".\"eventsRequested\", \"public\".\"odds_api_usage_log\".\"httpStatus\", \"public\".\"odds_api_usage_log\".\"caller\", \"public\".\"odds_api_usage_log\".\"createdAt\"",
    "expectLabel": "Odds API usage log insert",
    "expectFlags": []
  },
  {
    "name": "import duplicate check (existingPicksWhere)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -7374009714121011375)",
    "sql": "SELECT \"public\".\"picks\".\"id\", \"public\".\"picks\".\"capperId\", \"public\".\"picks\".\"sportId\", \"public\".\"picks\".\"homeTeam\", \"public\".\"picks\".\"awayTeam\", \"public\".\"picks\".\"gameTime\", \"public\".\"picks\".\"period\"::text, \"public\".\"picks\".\"betType\"::text, \"public\".\"picks\".\"betDetail\", \"public\".\"picks\".\"odds\", \"public\".\"picks\".\"oddsSource\"::text, \"public\".\"picks\".\"line\", \"public\".\"picks\".\"pickedSide\"::text, \"public\".\"picks\".\"mlFavoredSide\"::text, \"public\".\"picks\".\"propMarket\"::text, \"public\".\"picks\".\"playerName\" FROM \"public\".\"picks\" WHERE (\"public\".\"picks\".\"userId\" = $1 AND \"public\".\"picks\".\"capperId\" IN ($2) AND \"public\".\"picks\".\"sportId\" IN ($3) AND \"public\".\"picks\".\"gameTime\" >= $4 AND \"public\".\"picks\".\"gameTime\" <= $5) ORDER BY \"public\".\"picks\".\"id\" ASC OFFSET $6",
    "expectLabel": "Import duplicate check",
    "expectFlags": []
  },
  {
    "name": "feature flag overrides (loadFeatureFlagSnapshot)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -8238085463054961480)",
    "sql": "SELECT \"public\".\"feature_flag_user_overrides\".\"id\", \"public\".\"feature_flag_user_overrides\".\"userId\", \"public\".\"feature_flag_user_overrides\".\"flagKey\" FROM \"public\".\"feature_flag_user_overrides\" WHERE (\"public\".\"feature_flag_user_overrides\".\"enabled\" = $1 AND \"public\".\"feature_flag_user_overrides\".\"flagKey\" IN ($2,$3,$4)) OFFSET $5",
    "expectLabel": "Feature flag overrides",
    "expectFlags": []
  },
  {
    "name": "active recipients (getActiveRecipientIds)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid 8329266611920643981)",
    "sql": "SELECT \"public\".\"pick_recipients\".\"id\", \"public\".\"pick_recipients\".\"recipientUserId\" FROM \"public\".\"pick_recipients\" WHERE (\"public\".\"pick_recipients\".\"sourceUserId\" = $1 AND \"public\".\"pick_recipients\".\"status\" = CAST($2::text AS \"public\".\"PickRecipientStatus\")) OFFSET $3",
    "expectLabel": "Active recipients (import fan-out)",
    "expectFlags": []
  },
  {
    "name": "prop line exact read (exactLine)",
    "run": "prod pg_stat_statements 2026-12-07 (queryid -781405454036284821)",
    "sql": "SELECT \"public\".\"odds_prop_lines\".\"id\", \"public\".\"odds_prop_lines\".\"bookOrder\", \"public\".\"odds_prop_lines\".\"bookKey\", \"public\".\"odds_prop_lines\".\"playerName\", \"public\".\"odds_prop_lines\".\"price\" FROM \"public\".\"odds_prop_lines\" WHERE (\"public\".\"odds_prop_lines\".\"fetchId\" = $1 AND \"public\".\"odds_prop_lines\".\"side\" = $2 AND \"public\".\"odds_prop_lines\".\"point\" = $3) ORDER BY \"public\".\"odds_prop_lines\".\"bookOrder\" ASC OFFSET $4",
    "expectLabel": "Prop line exact read",
    "expectFlags": []
  },
  {
    "name": "swap market lines (the import's fresh listing, trimmed in Postgres)",
    "run": "hand-built from readTrimmed's Prisma.sql text (swap-market-lines.ts)",
    "sql": "SELECT /* swap-market-lines */ f.\"fetchedAt\", g.elem->>'id' AS id, g.elem->>'homeTeam' AS home, g.elem->>'awayTeam' AS away,\n      (SELECT jsonb_agg(x.v) FROM (\n         SELECT DISTINCT ON (m.mk->>'key') jsonb_build_object('book', COALESCE(b.bk->>'title', b.bk->>'key'), 'key', b.bk->>'key', 'market', m.mk) AS v\n         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(g.elem->'bookmakers') = 'array' THEN g.elem->'bookmakers' ELSE '[]'::jsonb END) WITH ORDINALITY AS b(bk, bord)\n         CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END) AS m(mk)\n         WHERE m.mk->>'key' IN ('h2h', 'spreads', 'totals')\n         ORDER BY m.mk->>'key', (b.bk->>'key' = 'fanduel') DESC, b.bord\n      ) x) AS markets\n    FROM (SELECT data, \"fetchedAt\" FROM odds_fresh_fetches WHERE \"sportKey\" = $1 AND \"fetchedAt\" IS NOT NULL ORDER BY \"fetchedAt\" DESC LIMIT 1) f\n    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.data) = 'array' THEN f.data ELSE '[]'::jsonb END) AS g(elem)\n    WHERE (g.elem->>'commenceTime')::timestamptz > now()",
    "expectLabel": "Swap market lines (fresh listing)",
    "expectFlags": []
  },
  {
    "name": "dashboard capper panels (buildCapperPanelsQuery)",
    "run": "buildCapperPanelsQuery(...).text at 20a49e4c (capper-panels.ts)",
    "sql": "\n    WITH roster AS (SELECT id, name, \"colorTag\", \"isFavorite\" FROM cappers WHERE \"userId\" = $1 AND NOT \"isTest\"),\nhot AS (\n    WITH el AS (\n      SELECT DISTINCT p.\"capperId\" AS cid\n      FROM picks p\n      WHERE p.\"userId\" = $2 AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p.\"gradedAt\" IS NOT NULL\n        AND p.\"gameTime\" >= $3::timestamp AND p.\"gameTime\" < $4::timestamp\n    ),\n    d AS (\n      SELECT el.cid, q.st, q.units, q.odds,\n        row_number() OVER (PARTITION BY el.cid ORDER BY q.\"gameTime\" DESC, q.\"createdAt\" DESC, q.id COLLATE \"C\" DESC) AS rn\n      FROM el\n      CROSS JOIN LATERAL (\n        SELECT p.status::text AS st, p.units, p.odds, p.\"gameTime\", p.\"createdAt\", p.id\n        FROM picks p\n        WHERE p.\"userId\" = $5 AND p.\"capperId\" = el.cid AND p.status IN ('WIN', 'LOSS') \n        ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n        LIMIT $6\n      ) q\n    ),\n    run AS (\n      SELECT d.cid, lead.st AS type,\n        COALESCE(min(d.rn) FILTER (WHERE d.st <> lead.st) - 1, count(*))::int AS n\n      FROM d JOIN d lead ON lead.cid = d.cid AND lead.rn = 1\n      GROUP BY d.cid, lead.st\n    ),\n    s AS (\n      SELECT run.cid, run.n, COALESCE(sum(p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END)) FILTER (WHERE p.odds <> 0), 0)::float8 AS u\n      FROM run JOIN d p ON p.cid = run.cid AND p.rn <= run.n\n      WHERE run.type = $7 AND run.n >= $8\n      GROUP BY run.cid, run.n\n    )\n    SELECT s.cid AS \"capperId\", r.name, r.\"colorTag\", s.n AS streak\n    FROM s JOIN roster r ON r.id = s.cid\n    ORDER BY s.n DESC, s.u DESC, lower(r.name) COLLATE \"C\", r.name COLLATE \"C\", r.id COLLATE \"C\"\n    LIMIT $9\n  ),\ncold AS (\n    WITH el AS (\n      SELECT DISTINCT p.\"capperId\" AS cid\n      FROM picks p\n      WHERE p.\"userId\" = $10 AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p.\"gradedAt\" IS NOT NULL\n        AND p.\"gameTime\" >= $11::timestamp AND p.\"gameTime\" < $12::timestamp\n    ),\n    d AS (\n      SELECT el.cid, q.st, q.units, q.odds,\n        row_number() OVER (PARTITION BY el.cid ORDER BY q.\"gameTime\" DESC, q.\"createdAt\" DESC, q.id COLLATE \"C\" DESC) AS rn\n      FROM el\n      CROSS JOIN LATERAL (\n        SELECT p.status::text AS st, p.units, p.odds, p.\"gameTime\", p.\"createdAt\", p.id\n        FROM picks p\n        WHERE p.\"userId\" = $13 AND p.\"capperId\" = el.cid AND p.status IN ('WIN', 'LOSS') \n        ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n        LIMIT $14\n      ) q\n    ),\n    run AS (\n      SELECT d.cid, lead.st AS type,\n        COALESCE(min(d.rn) FILTER (WHERE d.st <> lead.st) - 1, count(*))::int AS n\n      FROM d JOIN d lead ON lead.cid = d.cid AND lead.rn = 1\n      GROUP BY d.cid, lead.st\n    ),\n    s AS (\n      SELECT run.cid, run.n, COALESCE(sum(p.units) FILTER (WHERE p.odds <> 0), 0)::float8 AS u\n      FROM run JOIN d p ON p.cid = run.cid AND p.rn <= run.n\n      WHERE run.type = $15 AND run.n >= $16\n      GROUP BY run.cid, run.n\n    )\n    SELECT s.cid AS \"capperId\", r.name, r.\"colorTag\", s.n AS streak, -((CASE WHEN (s.u * 100::float8) - floor((s.u * 100::float8)) >= 0.5::float8 THEN ceil((s.u * 100::float8)) ELSE floor((s.u * 100::float8)) END) / 100::float8) AS units\n    FROM s JOIN roster r ON r.id = s.cid\n    ORDER BY s.n DESC, s.u DESC, lower(r.name) COLLATE \"C\", r.name COLLATE \"C\", r.id COLLATE \"C\"\n    LIMIT $17\n  ),\ndl AS (\n      SELECT r.id AS cid, q.win, q.\"gameTime\" AS gt,\n        row_number() OVER (PARTITION BY r.id ORDER BY q.\"gameTime\" DESC, q.\"createdAt\" DESC, q.id COLLATE \"C\" DESC) AS rn\n      FROM roster r\n      CROSS JOIN LATERAL (\n        SELECT (p.status = 'WIN') AS win, p.\"gameTime\", p.\"createdAt\", p.id\n        FROM picks p\n        WHERE p.\"userId\" = $18 AND p.\"capperId\" = r.id AND p.status IN ('WIN', 'LOSS')\n        ORDER BY p.\"gameTime\" DESC, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n        LIMIT $19\n      ) q\n    ),\nfalling AS (\n      SELECT t.cid AS \"capperId\", t.name, t.\"colorTag\", round(t.rel * 100)::int AS pct, round(t.score * 100)::int AS pts, t.baseline::float8 AS baseline,\n        (SELECT array_agg(d.win ORDER BY d.rn DESC) FROM dl d WHERE d.cid = t.cid AND d.rn <= $20::int) AS results\n      FROM (\n        SELECT s.cid, r.name, r.\"colorTag\", s.bn, round(s.bw::numeric / s.bn, 9) AS baseline,\n          round(s.rw::numeric / s.rn_n - s.bw::numeric / s.bn, 9) AS score,\n          round(s.rw::numeric * s.bn / NULLIF(s.rn_n * s.bw, 0) - 1, 9) AS rel\n        FROM (\n          SELECT cid,\n            count(*) FILTER (WHERE rn <= $21::int) AS rn_n,\n            count(*) FILTER (WHERE rn <= $22::int AND win) AS rw,\n            count(*) FILTER (WHERE rn > $23::int) AS bn,\n            count(*) FILTER (WHERE rn > $24::int AND win) AS bw\n          FROM dl GROUP BY cid\n        ) s\n        JOIN roster r ON r.id = s.cid\n        WHERE s.rn_n = $25::int AND s.bn >= $26::int\n          AND round(round(s.rw::numeric / s.rn_n - s.bw::numeric / s.bn, 9) * 100) <= -$27::int\n        ORDER BY rel ASC, s.bn DESC, r.id COLLATE \"C\"\n        LIMIT $28\n      ) t\n      ORDER BY t.rel ASC, t.bn DESC, t.cid COLLATE \"C\"\n    ),\nl20 AS (\n        SELECT r.id AS \"capperId\", r.name, r.\"colorTag\", f.wins, f.losses, f.pushes\n        FROM roster r\n        CROSS JOIN LATERAL (\n          SELECT (count(*) FILTER (WHERE q.st = 'WIN'))::int AS wins,\n                 (count(*) FILTER (WHERE q.st = 'LOSS'))::int AS losses,\n                 (count(*) FILTER (WHERE q.st = 'PUSH'))::int AS pushes\n          FROM (\n            SELECT p.status::text AS st\n            FROM picks p\n            WHERE p.\"userId\" = $29 AND p.\"capperId\" = r.id AND p.status IN ('WIN', 'LOSS', 'PUSH')\n            ORDER BY p.\"gradedAt\" DESC NULLS LAST, p.\"createdAt\" DESC, p.id COLLATE \"C\" DESC\n            LIMIT $30\n          ) q\n        ) f\n        WHERE f.wins + f.losses + f.pushes >= $31\n          AND EXISTS (SELECT 1 FROM picks p WHERE p.\"userId\" = $32 AND p.\"capperId\" = r.id AND p.\"datePosted\" >= $33::timestamp)\n      ),\nsv_feed AS (SELECT k.key, k.label FROM (VALUES ($34::text, $35::text),($36::text, $37::text),($38::text, $39::text),($40::text, $41::text),($42::text, $43::text),($44::text, $45::text),($46::text, $47::text)) AS k(key, label) WHERE k.key IS NOT NULL),\nsv_days AS (\n        SELECT g.\"sportKey\" AS key, (g.\"gameDate\" AT TIME ZONE 'UTC' AT TIME ZONE $48)::date AS day, bool_and(g.\"isPreseason\") AS pre\n        FROM game_results g\n        WHERE g.\"sportKey\" IN (SELECT key FROM sv_feed) AND g.\"gameDate\" >= $49::timestamp\n        GROUP BY 1, 2\n      ),\nsv_season AS (\n        SELECT s.key, s.start_day, s.last_day,\n          EXISTS (SELECT 1 FROM sv_days d WHERE d.key = s.key AND d.day < s.start_day) AS preceded\n        FROM (\n          SELECT x.key, max(x.day) AS last_day,\n            max(x.day) FILTER (WHERE x.gap IS NULL OR x.gap > $50::int) AS start_day\n          FROM (SELECT d.key, d.day, d.day - lag(d.day) OVER (PARTITION BY d.key ORDER BY d.day) AS gap FROM sv_days d WHERE NOT d.pre) x\n          GROUP BY x.key\n        ) s\n      ),\nsv_league AS (\n        SELECT COALESCE(sp.name, k.label) AS league, sp.id AS sid,\n          CASE\n            WHEN k.key IS NULL THEN false\n            WHEN EXISTS (SELECT 1 FROM sv_days d WHERE d.key = k.key AND d.day >= ($51::timestamp AT TIME ZONE 'UTC' AT TIME ZONE $52)::date - $53::int) THEN true\n            ELSE EXISTS (\n              SELECT 1\n              FROM (SELECT o.data FROM odds_snapshots o WHERE o.\"sportKey\" = k.key AND o.\"fetchDate\" >= (($54::timestamp AT TIME ZONE 'UTC' AT TIME ZONE $55)::date - $56::int)::text ORDER BY o.\"fetchDate\" DESC LIMIT 1) o\n              CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.data) = 'array' THEN o.data ELSE '[]'::jsonb END) AS g(elem)\n              WHERE g.elem->>'commenceTime' >= $57 AND g.elem->>'commenceTime' <= $58\n            )\n          END AS in_season,\n          CASE\n            WHEN z.key IS NULL THEN $59::timestamp\n            WHEN z.last_day < ($60::timestamp AT TIME ZONE 'UTC' AT TIME ZONE $61)::date - $62::int THEN $63::timestamp\n            WHEN z.preceded THEN (z.start_day::timestamp AT TIME ZONE $64 AT TIME ZONE 'UTC')\n            ELSE $65::timestamp\n          END AS start,\n          CASE\n            WHEN z.key IS NULL THEN 'fallback'\n            WHEN z.last_day < ($66::timestamp AT TIME ZONE 'UTC' AT TIME ZONE $67)::date - $68::int THEN 'upcoming'\n            WHEN z.preceded THEN 'feed'\n            ELSE 'fallback'\n          END AS src\n        FROM sv_feed k\n        FULL JOIN sports sp ON sp.name = k.label\n        LEFT JOIN sv_season z ON z.key = k.key\n      ),\nsv_g AS (\n        SELECT l.league, p.\"capperId\" AS cid,\n          (count(*) FILTER (WHERE p.status IN ('WIN', 'LOSS')))::int AS decided,\n          count(*)::int AS picks,\n          COALESCE(sum(CASE WHEN p.status = 'WIN' THEN p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) WHEN p.status = 'LOSS' THEN -p.units ELSE 0 END), 0)::float8 AS units,\n          COALESCE(sum(CASE WHEN p.status = 'WIN' THEN p.units * (CASE WHEN p.odds > 0 THEN p.odds::float8 / 100::float8 ELSE 100::float8 / NULLIF(abs(p.odds), 0)::float8 END) WHEN p.status = 'LOSS' THEN -p.units ELSE 0 END) FILTER (WHERE p.\"gameTime\" >= $69::timestamp), 0)::float8 AS u30,\n          (count(*) FILTER (WHERE p.\"gameTime\" >= $70::timestamp))::int AS n30\n        FROM picks p\n        JOIN sv_league l ON l.sid = p.\"sportId\"\n        WHERE p.\"userId\" = $71 AND p.status IN ('WIN', 'LOSS', 'PUSH') AND p.\"betType\" <> 'MLP' -- an MLP is in no league's record\n          AND p.\"gameTime\" >= $72::timestamp AND p.\"gameTime\" >= l.start\n          AND p.\"capperId\" IN (SELECT id FROM roster)\n          AND (l.in_season OR NOT EXISTS (SELECT 1 FROM sv_league a WHERE a.in_season))\n        GROUP BY l.league, p.\"capperId\"\n        HAVING count(*) FILTER (WHERE p.status IN ('WIN', 'LOSS')) >= 1\n      ),\nsavant AS (\n        SELECT t.league, t.cid AS \"capperId\", t.name, t.units, t.picks, t.u30, t.n30, t.pos,\n          round(100 * ((t.rk - 1) + t.tied / 2.0) / t.n)::int AS score\n        FROM (\n          SELECT a.*, r.name,\n            rank() OVER (PARTITION BY a.league ORDER BY a.adj) AS rk,\n            count(*) OVER (PARTITION BY a.league, a.adj) AS tied,\n            count(*) OVER (PARTITION BY a.league) AS n,\n            row_number() OVER (PARTITION BY a.league ORDER BY a.adj DESC, a.decided DESC, lower(r.name) COLLATE \"C\", r.name COLLATE \"C\", r.id COLLATE \"C\") AS pos\n          FROM (SELECT g.*, round((g.units / (g.decided + $73::int))::numeric, 9) AS adj FROM sv_g g) a\n          JOIN roster r ON r.id = a.cid\n        ) t\n        WHERE t.pos <= $74::int\n        ORDER BY t.league, t.pos\n      ),\nsv_leagues AS (\n        SELECT l.league, l.in_season AS \"inSeason\", l.src, to_char(l.start, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS start\n        FROM sv_league l\n        WHERE l.in_season OR (NOT EXISTS (SELECT 1 FROM sv_league a WHERE a.in_season) AND l.league IN (SELECT league FROM sv_g))\n      )\n    SELECT jsonb_build_object($75::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM hot o), '[]'::jsonb), $76::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM cold o), '[]'::jsonb), $77::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM falling o), '[]'::jsonb), $78::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM l20 o), '[]'::jsonb), $79::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM savant o), '[]'::jsonb), $80::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM sv_leagues o), '[]'::jsonb)) AS out\n  ",
    "expectLabel": "Dashboard capper panels",
    "expectFlags": []
  },
  {
    "name": "ticker odds: each game's id, teams and start, projected in Postgres (getTickerOddsUncached)",
    "run": "hand-built from getTickerOddsUncached's Prisma.sql text (odds.ts) at 20a49e4c",
    "sql": "\n    SELECT COALESCE(\n             (SELECT jsonb_agg(\n                       jsonb_build_object(\n                         'id', g.elem->>'id',\n                         'homeTeam', g.elem->>'homeTeam',\n                         'awayTeam', g.elem->>'awayTeam',\n                         'commenceTime', g.elem->>'commenceTime')\n                       ORDER BY g.ord)\n                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)\n                     WITH ORDINALITY AS g(elem, ord)),\n             '[]'::jsonb\n           ) AS games\n    FROM odds_snapshots s\n    WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = $2\n  ",
    "expectLabel": "Ticker odds (game list projection)",
    "expectFlags": []
  },
  {
    "name": "odds game stubs: id + commenceTime per fetchDate (getOddsGameStubs)",
    "run": "hand-built from getOddsGameStubs' Prisma.sql text (odds.ts) at 20a49e4c",
    "sql": "\n    SELECT s.\"fetchDate\",\n           COALESCE(\n             (SELECT jsonb_agg(jsonb_build_object('id', g->>'id', 'commenceTime', g->>'commenceTime'))\n                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END) AS g),\n             '[]'::jsonb\n           ) AS games\n    FROM odds_snapshots s\n    WHERE s.\"sportKey\" = $1 AND s.\"fetchDate\" = ANY($2::text[])\n  ",
    "expectLabel": "Odds game stubs (id + start)",
    "expectFlags": []
  },
  {
    "name": "board odds projection: bookmakers trimmed in Postgres (getBoardGamesProjection)",
    "run": "hand-built from getBoardGamesProjection's Prisma.sql text (odds-projections.ts) at 20a49e4c",
    "sql": "\n    SELECT COALESCE(\n             (SELECT jsonb_agg(\n                       (g.elem - 'bookmakers') || jsonb_build_object('bookmakers', bb.books)\n                       ORDER BY g.ord)\n                FROM jsonb_array_elements((CASE WHEN jsonb_typeof(s.data) = 'array' THEN s.data ELSE '[]'::jsonb END)) WITH ORDINALITY AS g(elem, ord)\n                CROSS JOIN LATERAL (\n                  SELECT COALESCE(\n                           jsonb_agg((f.bk - 'markets') || jsonb_build_object('markets', f.ms) ORDER BY f.bord)\n                             FILTER (WHERE f.bord = 1\n                                        OR (f.has_h2h AND NOT f.seen_h2h)\n                                        OR (f.has_spreads AND NOT f.seen_spreads)\n                                        OR (f.has_totals AND NOT f.seen_totals)),\n                           '[]'::jsonb) AS books\n                    FROM (\n                      SELECT w.bk, w.bord, w.ms, w.has_h2h, w.has_spreads, w.has_totals,\n                             COALESCE(bool_or(w.has_h2h) OVER prev, false) AS seen_h2h,\n                             COALESCE(bool_or(w.has_spreads) OVER prev, false) AS seen_spreads,\n                             COALESCE(bool_or(w.has_totals) OVER prev, false) AS seen_totals\n                        FROM (\n                          SELECT b.bk, b.bord, x.ms,\n                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = $1) AS has_h2h,\n                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = $2) AS has_spreads,\n                                 EXISTS (SELECT 1 FROM jsonb_array_elements(x.ms) e WHERE e->>'key' = $3) AS has_totals\n                            FROM jsonb_array_elements((CASE WHEN jsonb_typeof(g.elem->'bookmakers') = 'array' THEN g.elem->'bookmakers' ELSE '[]'::jsonb END)) WITH ORDINALITY AS b(bk, bord)\n                            CROSS JOIN LATERAL (\n                              SELECT COALESCE(jsonb_agg(m.mk ORDER BY m.mord), '[]'::jsonb) AS ms\n                                FROM jsonb_array_elements((CASE WHEN jsonb_typeof(b.bk->'markets') = 'array' THEN b.bk->'markets' ELSE '[]'::jsonb END)) WITH ORDINALITY AS m(mk, mord)\n                               WHERE m.mk->>'key' IN ($4,$5,$6)\n                            ) x\n                        ) w\n                      WINDOW prev AS (ORDER BY w.bord ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)\n                    ) f\n                ) bb\n             ),\n             '[]'::jsonb\n           ) AS games\n    FROM odds_snapshots s\n    WHERE s.\"sportKey\" = $7 AND s.\"fetchDate\" = $8\n  ",
    "expectLabel": "Board odds projection (/live, game page, import list)",
    "expectFlags": []
  }
];
