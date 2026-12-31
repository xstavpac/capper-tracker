import { Prisma } from "@prisma/client";
import { DB_ROW_THRESHOLD_DEFAULT, EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE } from "@/lib/admin-thresholds";

// Pure half of the admin DB Monitor (/admin/db-monitor): reads pg_stat_statements
// rows (fetched by src/server/data/db-monitor.ts in one statement) and turns them
// into what the page and the "Copy for Claude" report show - the statement text
// from FROM onward, a friendly label, red flags, and a rough byte estimate.
//
// Everything matches on the statement TEXT, the only thing pg_stat_statements
// keeps. That text is what Prisma / $queryRaw sent, with literal constants
// replaced by $n, so nothing below keys on a literal value.

export const DEFAULT_ROW_THRESHOLD = DB_ROW_THRESHOLD_DEFAULT;
export const TOP_STATEMENT_LIMIT = 30;

// ---------------------------------------------------------------------------
// Statement shape
// ---------------------------------------------------------------------------

// One line, comments dropped, and the `"public".` schema prefix Prisma puts on
// every name removed (every app table is in public; it only adds noise). The
// comments have to go before whitespace collapses - a `--` comment left in a
// one-line string would swallow the rest of the statement.
export function normalizeSql(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/"public"\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Index of the first `keyword` (a word, matched case-insensitively) at
// parenthesis depth 0 and outside quotes, searching from `from`; -1 if none.
// Depth matters: `extract(epoch FROM p."createdAt")` and subqueries both carry
// a FROM that isn't the statement's own.
function topLevelIndexOf(sql: string, keyword: string, from = 0): number {
  const kw = keyword.toUpperCase();
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (
      i >= from &&
      depth === 0 &&
      sql.slice(i, i + kw.length).toUpperCase() === kw &&
      !/\w/.test(sql[i - 1] ?? " ") &&
      !/\w/.test(sql[i + kw.length] ?? " ")
    ) {
      return i;
    }
  }
  return -1;
}

// The first top-level index of any of `keywords` from `from`, or the end.
function topLevelEnd(sql: string, keywords: string[], from: number): number {
  const hits = keywords.map((k) => topLevelIndexOf(sql, k, from)).filter((i) => i >= 0);
  return hits.length ? Math.min(...hits) : sql.length;
}

export type StatementShape = {
  // normalizeSql(query)
  text: string;
  // What the monitor shows: a plain SELECT from its own FROM onward (the
  // column list is the long, uninteresting part). A WITH / INSERT / UPDATE /
  // DELETE is shown whole - a CTE statement's work is in its CTEs, before the
  // final FROM.
  tail: string;
  // Names after FROM / JOIN / UPDATE / INTO anywhere in the statement.
  tables: string[];
  // The table the outermost SELECT reads, when it reads one directly.
  primaryTable: string | null;
  // How many "picks"."col" entries the outermost SELECT list names.
  picksColumnsSelected: number;
  // The outermost WHERE clause (without the keyword), "" if none.
  where: string;
  hasLimit: boolean;
  // Any gameTime comparison (>=, >, <=, <) anywhere - a date bound.
  hasGameTimeBound: boolean;
};

export function describeStatement(query: string): StatementShape {
  const text = normalizeSql(query);
  const isSelect = /^SELECT\b/i.test(text);
  const fromIdx = isSelect ? topLevelIndexOf(text, "FROM") : -1;
  const tail = fromIdx >= 0 ? text.slice(fromIdx) : text;
  const selectList = fromIdx >= 0 ? text.slice(0, fromIdx) : "";

  const tables = Array.from(
    new Set(Array.from(text.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/gi), (m) => m[1]))
  );
  const primary = fromIdx >= 0 ? /^FROM "?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(tail) : null;

  let where = "";
  if (fromIdx >= 0) {
    const w = topLevelIndexOf(tail, "WHERE");
    if (w >= 0) where = tail.slice(w + 5, topLevelEnd(tail, ["GROUP", "ORDER", "LIMIT", "OFFSET", "HAVING"], w)).trim();
  }

  return {
    text,
    tail,
    tables,
    primaryTable: primary ? primary[1] : null,
    picksColumnsSelected: (selectList.match(/"picks"\."/g) ?? []).length,
    where,
    hasLimit: topLevelIndexOf(tail, "LIMIT") >= 0,
    hasGameTimeBound: /"gameTime"\s*(?:>=|<=|>|<)/.test(text),
  };
}

// A Prisma findMany/findFirst with no `select` names every scalar column. The
// count comes from the generated client so it follows the schema; the slack
// covers statements recorded before the last few columns were added (the
// retired shapes were 29 columns, the schema was 30 before the four posted-odds
// columns, 34 with them).
export const PICK_COLUMN_COUNT = Object.keys(Prisma.PickScalarFieldEnum).length;
// 3 + the 4 posted-odds columns (postedLine, oddsCapturedAt, oddsBook, oddsNullReason) + uniqueKey + enteredLive + the 13
// +EV columns (evImportPct ... evUnavailableReason) + maxStake: the threshold stays 29 columns, so the same statements stay
// full-row reads, and the 18-column projected board read and the 20-column /picks read still do not.
const FULL_ROW_SLACK = 23;

export function isFullRowPicks(s: StatementShape): boolean {
  return s.picksColumnsSelected >= PICK_COLUMN_COUNT - FULL_ROW_SLACK;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

const USER_EQ = /"picks"\."userId" = \$\d+/;
const SPORT_EQ = /"picks"\."sportId" = \$\d+/;
const STATUS_EQ = /"picks"\."status" = /;
const CAPPER_EQ = /"picks"\."capperId" = \$\d+/;
const CAPPER_IN = /"picks"\."capperId" IN \(/;
const ID_IN = /"picks"\."id" IN \(/;
const GAME_TIME_GTE = /"picks"\."gameTime" >= /;
const GAME_TIME_LT = /"picks"\."gameTime" <=? /;
// grading.ts dueCandidateSql's retry-backoff probe (pg_stat_statements swaps the 1 for $n).
const DUE_BACKOFF_PROBE = /NOT EXISTS \(SELECT (?:1|\$\d+) FROM pick_grade_failures f WHERE f\."pickId" = p\.id AND f\."nextAttemptAt" > /;
// grading.ts matchingFinalSql: the finals-first gate's probe of game_results.
const FINALS_FIRST_PROBE = /FROM game_results r WHERE r\."sportKey" = \$\d+/;
const ORDER_GAME_TIME = /ORDER BY "picks"\."gameTime"/;
const ORDER_GAME_TIME_ASC = /ORDER BY "picks"\."gameTime" ASC/;
const ORDER_GAME_TIME_DESC = /ORDER BY "picks"\."gameTime" DESC/;

const touchesPicks = (s: StatementShape) => s.tables.includes("picks");
const has = (s: StatementShape, re: RegExp) => re.test(s.text);
const reads = (s: StatementShape, table: string) => s.primaryTable === table;
const inserts = (s: StatementShape, table: string) => s.text.startsWith(`INSERT INTO "${table}" `);
// The outermost WHERE with its grouping parentheses dropped, and the trailing
// always-true conjunct Prisma adds to a findUnique (`AND 1=1`, which
// pg_stat_statements stores as `AND $4=$5`) cut off.
const whereOf = (s: StatementShape) =>
  s.where
    .replace(/[()]/g, "")
    .replace(/ AND (?:1=1|\$\d+=\$\d+)$/, "")
    .trim();
const whereIs = (s: StatementShape, re: RegExp) => re.test(whereOf(s));
const GR_SPORT_ONLY = /^"game_results"\."sportKey" = \$\d+$/;
// Two or more (sportKey, fetchDate) pairs OR'ed: Prisma's batch of concurrent odds_snapshots findUniques.
const ODDS_KEY_PAIR = String.raw`"odds_snapshots"\."sportKey" = \$\d+ AND "odds_snapshots"\."fetchDate" = \$\d+`;
const ODDS_KEY_PAIRS_OR = new RegExp(`^${ODDS_KEY_PAIR}(?: OR ${ODDS_KEY_PAIR})+$`);
// A findMany with no `where` sends `WHERE 1=1` (pg_stat_statements: `$2=$3`).
const ALWAYS_TRUE = /^(?:1=1|\$\d+=\$\d+)$/;
const isRosterTable = (t: string | null) => t !== null && /^(?:nfl|mlb|nhl|nba)_roster_players$/.test(t);
// Both whole-table roster reads select the row id (Prisma adds the key); they
// differ in column order. The refresh's diff read names the league's player
// id right after it (roster-table-adapter.ts); the cache read names it last.
const ROSTER_DIFF_COLUMNS = /^SELECT "(?:nfl|mlb|nhl|nba)_roster_players"\."id", "(?:nfl|mlb|nhl|nba)_roster_players"\."(?:espn|mlb)PlayerId",/;

// A label whose statement reads a sport's whole history by design. Under
// maxAvgRows it is shown with `note` instead of a row-threshold flag.
export type ExpectedHeavy = { maxAvgRows: number; note: string };
const DAILY_FULL_HISTORY: ExpectedHeavy = { maxAvgRows: EXPECTED_HEAVY_MAX_AVG_ROWS, note: EXPECTED_HEAVY_NOTE };
// A manual script that reads every qualifying pick on purpose. Its row count is the
// whole history, which grows with the table, so no fixed ceiling fits it: nothing is
// ever above Infinity, so the row-threshold flag never fires.
const MANUAL_ALL_HISTORY: ExpectedHeavy = { maxAvgRows: Infinity, note: "expected (manual script, all history)" };

// Shared with query-stat-snapshots.ts (which imports this module), so the DB Monitor and
// the trend panel name the readStoredLines statement the same way.
export const RECENT_SWINGS_LINES_LABEL = "Recent swings (stored lines)";

export type StatementLabel = {
  label: string;
  source: string;
  matches: (s: StatementShape) => boolean;
  expected?: ExpectedHeavy;
  // Bytes per returned row, for a statement whose result columns aren't plain table columns
  // (raw SQL over CTEs or JSON paths), so rowBytesFor can't add them up from COLUMN_BYTES.
  // Each value is derived from the measured column widths of what the statement returns.
  rowBytes?: number;
};

// First match wins. Each fingerprint was taken from the statement its code
// path actually sends (captured with a query log against the local DB, or for
// three cron upserts that need live feeds, from production's
// pg_stat_statements - see db-monitor-fixtures.ts); db-monitor-acceptance-
// test.ts pins that every fixture gets its own label and no other.
export const STATEMENT_LABELS: StatementLabel[] = [
  {
    label: "Fuzzy grading",
    source: "regradeAllFuzzyMatchedPicks (grade-picks cron)",
    matches: (s) => touchesPicks(s) && has(s, /"picks"\."gradedViaFuzzyMatch" = /),
  },
  {
    // The cron's gated read and its count(): the due read plus the finals-first
    // EXISTS on game_results (grading.ts finalsFirstSql).
    label: "Grading pending (finals-first)",
    source:
      "readDuePendingPicks (grade-picks cron): due picks a stored final could grade, or whose game started 8 h+ ago; its count is the gradeable backlog, run only when the 500 cap overflows",
    matches: (s) =>
      touchesPicks(s) &&
      has(s, DUE_BACKOFF_PROBE) &&
      has(s, /WHERE p\."sportId" = \$\d+ AND /) &&
      has(s, FINALS_FIRST_PROBE),
  },
  {
    // The ungated read and its count() - both cross-user, sport + PENDING +
    // lookback. Today's SQL (readDueCandidatePicks: one NOT EXISTS backoff
    // probe), and the retired Prisma findMany / count (two LEFT JOINs of
    // pick_grade_failures), which read the same set.
    label: "Grading pending (sweep)",
    source:
      "readDuePendingPicks (grade-picks cron, the 3-hourly sweep): every pick due a grading attempt - game started, outside any retry backoff",
    matches: (s) =>
      touchesPicks(s) &&
      ((has(s, DUE_BACKOFF_PROBE) && has(s, /WHERE p\."sportId" = \$\d+ AND /) && !has(s, FINALS_FIRST_PROBE)) ||
        (has(s, SPORT_EQ) && has(s, STATUS_EQ) && has(s, GAME_TIME_GTE) && !has(s, USER_EQ))),
  },
  {
    label: "Grading pending (page)",
    source: "gradePendingPicks (page-load grading, one user's sport): the same due read as the cron's sweep",
    matches: (s) => touchesPicks(s) && has(s, DUE_BACKOFF_PROBE) && has(s, /WHERE p\."userId" = \$\d+ AND p\."sportId" = \$\d+ AND /),
  },
  {
    // One upsert per pool of misses; the backoff column is set in the same statement.
    label: "Grade-failure write",
    source: "recordGradeFailures (grading-failures.ts, gradePickPool)",
    matches: (s) => s.text.startsWith("INSERT INTO pick_grade_failures "),
  },
  {
    label: "Grade-failure clear (graded pick)",
    source: "clearGradeFailures (gradePickPool when a pick grades; updatePickStatus)",
    matches: (s) => s.text.startsWith('DELETE FROM pick_grade_failures WHERE "pickId" = ANY('),
  },
  {
    label: "Grade-failure reset (new/changed game data)",
    source: "resetGradeFailuresForGames (persistFinalScores, only when a final was created or changed)",
    matches: (s) => s.text.startsWith('DELETE FROM pick_grade_failures WHERE "pickId" IN ('),
  },
  {
    // getPicksForGame(s): one user's sport, a gameTime window. Matches both the
    // +-2-day full-row read and #277's +-6h projected one.
    label: "Board window",
    source: "getPicksForGames / getPicksForGame (/live board, game detail)",
    matches: (s) => touchesPicks(s) && has(s, USER_EQ) && has(s, SPORT_EQ) && has(s, GAME_TIME_GTE) && has(s, GAME_TIME_LT),
  },
  {
    label: "/picks",
    source: "getFilteredPicksForUser (date range) / getPendingPicksForUser",
    matches: (s) =>
      touchesPicks(s) &&
      has(s, USER_EQ) &&
      !has(s, SPORT_EQ) &&
      ((has(s, GAME_TIME_GTE) && has(s, GAME_TIME_LT) && has(s, ORDER_GAME_TIME_DESC)) ||
        (has(s, STATUS_EQ) && has(s, ORDER_GAME_TIME_ASC) && !s.hasGameTimeBound)),
  },
  {
    // "Load older picks": one keyset page (LIMIT 51) strictly before the
    // window, ordered gameTime DESC, id DESC - the id tiebreak is the
    // fingerprint. Also its one-row reload after a row's result changes,
    // which reads the 18 ledger columns (the full-row findFirst by id +
    // userId in updatePickStatus is a different statement).
    label: "/picks older",
    source: "getOlderPicks / reloadOlderLedgerRow (picks-older.ts, loadOlderPicksAction)",
    matches: (s) =>
      touchesPicks(s) &&
      s.hasLimit &&
      ((has(s, USER_EQ) && has(s, /ORDER BY "picks"\."gameTime" DESC, "picks"\."id" DESC/)) ||
        (whereIs(s, /^"picks"\."id" = \$\d+ AND "picks"\."userId" = \$\d+$/) && !isFullRowPicks(s))),
  },
  {
    label: "Slip id IN",
    source: "getSlipPickStatesAction (parlay slip)",
    matches: (s) => touchesPicks(s) && has(s, USER_EQ) && has(s, ID_IN),
  },
  {
    label: "Capper comparison",
    source: "getCapperComparison (/charts compare)",
    matches: (s) => touchesPicks(s) && has(s, USER_EQ) && has(s, CAPPER_EQ) && has(s, ORDER_GAME_TIME_ASC),
  },
  {
    label: "Record bundle",
    source: "getCapperLeagueRecords (league/category records SQL)",
    matches: (s) => /^WITH base AS MATERIALIZED \(/.test(s.text) && /"cardReq"/.test(s.text),
  },
  {
    // Anchored at the start, with the panel's own WHERE and window: the same
    // `WITH g AS (SELECT p."capperId" AS cid, p.category AS cat` opening is
    // the specialist-candidates CTE, which the /cappers bundle nests inside
    // itself.
    label: "Category panel",
    source: "getSportCategoryPanelData (SQL category panel, /live)",
    matches: (s) =>
      /^WITH g AS \( SELECT p\."capperId" AS cid, p\.category AS cat\b/.test(s.text) &&
      /\bp\.category IS NOT NULL\b/.test(s.text) &&
      /\bPARTITION BY cat\b/.test(s.text),
    // cid 28 + cat 9 + k ~40 + six small ints ~15.
    rowBytes: 92,
  },
  {
    // Today's panel read: only the sport's chip-set categories (`p.category = ANY($2::text[])`),
    // where the entry above is the older all-categories shape (`p.category IS NOT NULL`).
    label: "Category panel (chip-set ANY)",
    source: "queryCategoryPanel (capper-list-aggregates.ts), via getSportCategoryPanelData (/live category panel)",
    matches: (s) =>
      /^WITH g AS \( SELECT p\."capperId" AS cid, p\.category AS cat\b/.test(s.text) &&
      /\bp\.category = ANY\(\$\d+::text\[\]\)/.test(s.text) &&
      /\bPARTITION BY cat\b/.test(s.text),
    rowBytes: 92,
  },

  // ---- Page loads ----
  {
    label: "Session user",
    source: "getCurrentUser / requireUser (server/auth.ts), every signed-in request",
    matches: (s) => reads(s, "users") && whereIs(s, /^"users"\."supabaseId" = \$\d+$/),
  },
  {
    // The cached roster's fill (capper-roster.ts): id, name, colorTag, isFavorite. Entries
    // recorded before it read id + name (#297), and before that the whole row (notes, photo
    // url) - all match; the ORDER BY is the fingerprint. With the cache this is about one read
    // per user per capper change (or hour), not one per page load.
    label: "Capper roster",
    source: "getCapperRoster / getCappersForUser (capper-roster.ts; /picks, /charts, /picks/import, /live category panel, /live board capper names)",
    matches: (s) => reads(s, "cappers") && has(s, /"cappers"\."userId" = \$\d+/) && has(s, /ORDER BY "cappers"\."isFavorite" DESC/),
  },
  {
    // The user's cappers by name, in no order: id + name since #297 / #312;
    // entries recorded before them (find-or-create, the parlay import) read the
    // whole row. Once per import action (the roster read inside the pick import's
    // transaction, the parlay import's own read); findOrCreateCapper scans only for a
    // manual create, since the imports pass it the roster they already read.
    label: "Capper names (import / find-or-create)",
    source: "findOrCreateCapper scan (manual create), resolveImportRefs and insertPicksDeduped for the pick import, bulkImportParlaysAction",
    matches: (s) => reads(s, "cappers") && whereIs(s, /^"cappers"\."userId" = \$\d+$/) && !has(s, /\bORDER BY\b/) && !has(s, /"_aggr_count_picks"/),
  },
  {
    // Only the cappers a pick write names, matched on the normalizeName twin in SQL: replaced
    // insertPicksDeduped's whole-roster read (the "Capper names" entry above), so a call returns
    // about one row per distinct capper in the request, not the user's whole roster.
    label: "Capper names (targeted, pick write)",
    source: "readCappersByNormalizedNames (capper-find-or-create.ts), via insertPicksDeduped: imports, ingest, recipient copies",
    matches: (s) => reads(s, "cappers") && has(s, /regexp_replace\(lower\(translate\(name, /) && has(s, /= ANY\(\$\d+::text\[\]\)/),
  },
  {
    // Prisma's follow-up read for `include: { capper: ... }` on a picks
    // findMany. Each IN-list length is its own pg_stat_statements entry.
    label: "Capper include",
    source: "picks findMany include capper (getPicksForGames, getPendingPicksForUser, /picks lists)",
    matches: (s) => reads(s, "cappers") && whereIs(s, /^"cappers"\."id" IN [$\d,]+$/),
  },
  {
    // Raw SQL scoped to the user's picks since this PR (alias "pickCount"); entries recorded
    // before it are Prisma's _count join, whose subquery grouped every user's picks.
    label: "Cappers with pick counts",
    source: "loadCappersWithPickCounts (/cappers, capper detail; 60s cache)",
    matches: (s) => reads(s, "cappers") && (has(s, /"_aggr_count_picks"/) || has(s, /AS "pickCount"/)),
  },
  {
    label: "Capper all-time W-L",
    source: "getCapperAllTimeRecords (picks-summary.ts, /picks)",
    matches: (s) => touchesPicks(s) && has(s, USER_EQ) && has(s, CAPPER_IN) && has(s, /GROUP BY "picks"\."capperId", "picks"\."status"/),
  },
  {
    label: "/picks final scores",
    source: "getFinalScoresForPicks (picks-summary.ts, /picks)",
    matches: (s) => reads(s, "game_results") && has(s, /"game_results"\."sportKey" IN \(/) && has(s, /"game_results"\."gameDate" >= /),
  },
  {
    // getMostBacked has the same HAVING but also bool_or(b.pending).
    label: "Day consensus",
    source: "getDayConsensus (picks-glance.ts, /picks at a glance)",
    matches: (s) => has(s, /HAVING count\(DISTINCT b\."capperId"\) >= /) && !has(s, /\bbool_or\(/),
  },
  // ---- grade-picks cron (every 15 min; the page-load grading paths share these) ----
  {
    // findUnique by name: 4 per sport per run (picks, fuzzy regrade, legs, leg regrade).
    label: "Grading sport lookup",
    source: "gradeAllPendingPicks / regradeAllFuzzyMatchedPicks / gradeAllPendingLegs / regradeAllFuzzyMatchedLegs",
    matches: (s) => reads(s, "sports") && whereIs(s, /^"sports"\."name" = \$\d+$/) && s.hasLimit,
  },
  {
    // A cold instance reads once per sport an hour (sport-ids.ts memo); it used to be one read
    // before every board and game-detail pick read.
    label: "Sport lookup (board)",
    source: "getSportIdByNameInsensitive (sport-ids.ts; getPicksForGame / getPicksForGames, /live board, game detail)",
    matches: (s) => reads(s, "sports") && whereIs(s, /^"sports"\."name" ILIKE \$\d+$/) && s.hasLimit,
  },
  {
    // Reference tables that change a few times a year. getSportsWithLeagues (a sports
    // read plus Prisma's leagues follow-up) runs uncached on /picks, /charts and
    // /picks/import; the other sports reads are id / name-list lookups. The two
    // single-name lookups above keep their own labels.
    label: "Sports / leagues reference read",
    source: "getSportsWithLeagues (picks.ts; /picks, /charts, /picks/import) and the sports id / name reads in the pick actions and imports",
    matches: (s) =>
      (reads(s, "sports") || reads(s, "leagues")) && !(s.hasLimit && whereIs(s, /^"sports"\."name" (?:=|ILIKE) \$\d+$/)),
  },
  {
    label: "Game results window",
    source:
      "loadCandidatePool (grading.ts): the grade-picks cron's one shared pool per sport-run (grading-run.ts), page-load grading and findMatchingGameResult - +-6 h windows around the picks. The +-2-day span shape (gameDate < $n) is the pre-#B per-pass read",
    matches: (s) =>
      reads(s, "game_results") &&
      (whereIs(s, /^"game_results"\."sportKey" = \$\d+ AND "game_results"\."gameDate" >= \$\d+ AND "game_results"\."gameDate" < \$\d+$/) ||
        whereIs(
          s,
          /^"game_results"\."sportKey" = \$\d+ AND "game_results"\."gameDate" >= \$\d+ AND "game_results"\."gameDate" <= \$\d+(?: OR "game_results"\."gameDate" >= \$\d+ AND "game_results"\."gameDate" <= \$\d+)*$/
        )),
  },
  {
    label: "Fuzzy gate: last OK run",
    source:
      "loadGradeRunGates (grading-run.ts): the previous OK grade-picks run's start, once per cron run (fuzzy re-check gate and finals-first sweep)",
    matches: (s) => reads(s, "cron_runs") && has(s, /"cron_runs"\."name" = \$\d+ AND "cron_runs"\."status" = /) && has(s, /"cron_runs"\."startedAt" < \$\d+/),
  },
  {
    label: "Fuzzy gate: new finals",
    source: "readNewFinalTimes (grading.ts): game times of finals stored since the last OK run, per sport per cron run (gameDate only)",
    matches: (s) =>
      reads(s, "game_results") &&
      whereIs(s, /^"game_results"\."sportKey" = \$\d+ AND "game_results"\."createdAt" >= \$\d+ AND "game_results"\."gameDate" >= \$\d+$/),
  },
  {
    label: "Game results by externalId",
    source:
      "gradeSportRun's fuzzy gate (grading-run.ts: game times of finals this run's score refresh corrected) and reconcileStarters (stat-snapshots.ts)",
    matches: (s) => reads(s, "game_results") && whereIs(s, /^"game_results"\."sportKey" = \$\d+ AND "game_results"\."externalId" IN \$\d+(?:,\s?\$\d+)*$/),
  },
  {
    label: "Game results linescore by id",
    source: "CandidatePool.loadLinescores (grading.ts): linescoreJson for matched games whose pick reads a period score",
    matches: (s) => reads(s, "game_results") && /^SELECT "game_results"\."id", "game_results"\."linescoreJson" FROM /.test(s.text),
  },
  {
    label: "Grading pending legs",
    source: "gradeAllPendingLegs (parlay-grading.ts)",
    matches: (s) => s.tables.includes("legs") && has(s, /"legs"\."sportId" = \$\d+/) && has(s, /"legs"\."status" = /) && has(s, /"legs"\."gameTime" >= /),
  },
  {
    label: "Final-score state",
    source: "fetchExistingResultState (persistFinalScores, grade-picks + refresh-scores)",
    matches: (s) => s.tail.startsWith('FROM game_results WHERE "sportKey" = ') && has(s, /"externalId" = ANY\(/),
  },
  {
    label: "Final-score write (new/changed)",
    source: "persistFinalScores (grading.ts); only new or changed finals are written; each update-field combination is its own entry",
    matches: (s) => inserts(s, "game_results") && has(s, /ON CONFLICT \("sportKey","externalId"\)/),
  },

  // ---- refresh-scores cron (daily) ----
  {
    label: "Odds for tendencies",
    source: "getOddsGamesForTendencies (recomputeTeamTendencies)",
    matches: (s) =>
      /^FROM odds_snapshots s CROSS JOIN LATERAL jsonb_array_elements\(/.test(s.tail) && /WHERE s\."sportKey" = \$\d+ ORDER BY s\."fetchDate", g\.ord$/.test(s.tail),
    expected: DAILY_FULL_HISTORY,
  },
  {
    label: "Tendency game results",
    source: "recomputeTeamTendencies (team-tendencies.ts)",
    matches: (s) => reads(s, "game_results") && whereIs(s, /^"game_results"\."sportKey" = \$\d+ AND "game_results"\."isPreseason" = \$\d+$/),
  },
  {
    label: "Tendency upsert",
    source: "recomputeTeamTendencies (team-tendencies.ts)",
    matches: (s) => inserts(s, "team_tendencies"),
  },
  {
    label: "Tendencies by sport",
    source: "snapshotTeamTendencies (team-tendencies.ts)",
    matches: (s) => reads(s, "team_tendencies") && whereIs(s, /^"team_tendencies"\."sportKey" = \$\d+$/),
  },
  {
    label: "Tendency snapshot upsert",
    source: "snapshotTeamTendencies (team-tendencies.ts)",
    matches: (s) => inserts(s, "team_tendency_snapshots"),
  },
  {
    // One team's whole history: since #310 only the per-team fallback (a team
    // or asOf outside a sync pass's batch); before it, every decay-delta input.
    label: "Tendency history (model)",
    source: "resolveTeamTendency (model-engine/resolver.ts, decay-delta sync)",
    matches: (s) =>
      reads(s, "team_tendency_snapshots") &&
      whereIs(s, /^"team_tendency_snapshots"\."sportKey" = \$\d+ AND "team_tendency_snapshots"\."teamName" = \$\d+$/) &&
      has(s, /ORDER BY "team_tendency_snapshots"\."snapshotDate" ASC/),
  },
  {
    // #310: one read per decay-delta sync pass for every team it can resolve,
    // bounded to the pass's asOf span (raw SQL with a per-team floor subquery).
    label: "Tendency history (batch)",
    source: "createTendencyHistorySource (model-engine/tendency-history.ts, decay-delta sync)",
    matches: (s) =>
      /^FROM team_tendency_snapshots t WHERE t\."sportKey" = \$\d+ AND t\."teamName" = ANY\(/.test(s.tail) &&
      has(s, /SELECT max\(s\."snapshotDate"\)/),
  },
  {
    label: "Game observations (model)",
    source: "resolveAllGameObservations (model-engine/observations.ts, decay-delta sync)",
    matches: (s) => reads(s, "game_results") && whereIs(s, GR_SPORT_ONLY) && has(s, /ORDER BY "game_results"\."gameDate" ASC OFFSET/),
    expected: DAILY_FULL_HISTORY,
  },
  {
    label: "Decay-delta persisted ids",
    source: "persistGradedDecayDeltaGames (model-engine/decay-delta-predictions.ts)",
    matches: (s) =>
      reads(s, "decay_delta_predictions") &&
      whereIs(s, /^"decay_delta_predictions"\."modelId" = \$\d+ AND "decay_delta_predictions"\."gameResultId" IS NOT NULL$/),
    expected: DAILY_FULL_HISTORY,
  },
  {
    label: "Team record snapshot",
    source: "captureTeamRecordSnapshots (team-record.ts, NFL)",
    matches: (s) =>
      inserts(s, "team_record_snapshots") ||
      (reads(s, "game_results") && whereIs(s, GR_SPORT_ONLY) && has(s, /"game_results"\."isPreseason" FROM/) && !has(s, /ORDER BY/)),
  },
  {
    label: "Situational snapshot upsert",
    source: "captureSituationalRateSnapshots (situational-snapshots.ts, NFL)",
    matches: (s) => inserts(s, "situational_rate_snapshots"),
  },
  {
    // Every non-preseason NFL final with captured game facts, all history, quarter and
    // scoring-play JSON included: all-time rates, once per daily cron run. The per-team
    // variant (getNflTeamSituationalRates) has no app caller.
    label: "NFL situational rates read",
    source: "getAllNflTeamSituationalRates (nfl-game-pulse-situations.ts), via captureSituationalRateSnapshots (refresh-scores cron, daily)",
    matches: (s) => reads(s, "game_results") && has(s, /"game_results"\."quartersJson" IS NOT NULL/),
  },
  {
    label: "NFL team stat upsert",
    source: "captureNflTeamStatSnapshots (stat-snapshots.ts)",
    matches: (s) => inserts(s, "nfl_team_stat_snapshots"),
  },

  // ---- roster tables (nfl / mlb / nhl / nba _roster_players) ----
  {
    // The whole table, no filter (WHERE 1=1): one league's grading + import
    // views. Behind the Data Cache since #302, so about once a day per league.
    label: "Roster cache (grading / import recovery)",
    source: "nfl/mlb/nhl/nba-roster-cache.ts readAll (prop grading fallback, recover-unresolved-picks)",
    matches: (s) => isRosterTable(s.primaryTable) && whereIs(s, ALWAYS_TRUE) && !has(s, ROSTER_DIFF_COLUMNS),
  },
  {
    // The same whole-table read in the refresh's column order: it diffs the
    // feed against it before writing. Daily, all rows by design.
    label: "Roster refresh diff",
    source: "roster-table-adapter.ts readForDiff (refresh-rosters cron, scripts/load-*-roster.ts)",
    matches: (s) => isRosterTable(s.primaryTable) && whereIs(s, ALWAYS_TRUE) && has(s, ROSTER_DIFF_COLUMNS),
    expected: DAILY_FULL_HISTORY,
  },
  {
    label: "NFL roster names (bulk import)",
    source: "getCachedNflRosterFullNames before this branch (its own 1 h Data Cache); it now serves from the roster cache above, so this shape stops growing",
    matches: (s) => reads(s, "nfl_roster_players") && whereIs(s, /^"nfl_roster_players"\."active" = \$\d+$/),
  },
  // ---- Capper merge, build-time migrations ----
  {
    // The capper merge reads the kept and the moved capper's picks inside its transaction: one
    // statement shape for both (userId + capperId, id order, no LIMIT).
    label: "Capper merge (pick read)",
    source: "the Merge cappers action on /cappers (cappers.ts): the kept and the moved capper's picks, read in its transaction",
    matches: (s) =>
      reads(s, "picks") && whereIs(s, /^"picks"\."userId" = \$\d+ AND "picks"\."capperId" = \$\d+$/) && has(s, /ORDER BY "picks"\."id" ASC/) && !s.hasLimit,
  },
  {
    // `prisma migrate deploy` lists the applied migrations; deploy-migrate.mjs runs it once per
    // production Vercel build. Any statement on the table (the INSERT / UPDATE that records a
    // new migration) has the same source.
    label: "Migrate deploy (build-time)",
    source: "prisma migrate deploy (scripts/deploy-migrate.mjs, package.json build; production builds only)",
    matches: (s) => s.tables.includes("_prisma_migrations"),
  },
  // ---- Platform rates (platform-category-rates.ts; the Parlay Generator's scoring) ----
  {
    // One statement inside Postgres over every decided pick, nightly. It returns two counts.
    label: "Platform rates recompute",
    source: "recomputePlatformCategoryRates (platform-category-rates.ts, refresh-scores cron)",
    matches: (s) => /^WITH market_keys\(/.test(s.text),
  },
  {
    // The whole small table, behind a shared Data Cache entry the cron clears: about one read a day.
    label: "Platform rates read",
    source: "getPlatformCategoryRates (platform-category-rates.ts, the Standard generator's snapshot)",
    matches: (s) => reads(s, "platform_category_rates") && whereIs(s, ALWAYS_TRUE),
  },
  // ---- Heavy Consensus (heavy-consensus.ts; the Live tab's hit rate and its nightly history) ----
  {
    // One viewer's settled markets at the 8-capper minimum, behind a per-user Data
    // Cache entry (24 h; the nightly recompute clears them all with one tag).
    label: "Heavy Consensus rate (per user)",
    source: "getHeavyConsensusRate (heavy-consensus.ts, /live and /live/[gameId])",
    matches: (s) =>
      reads(s, "heavy_consensus_markets") &&
      whereIs(s, /^"heavy_consensus_markets"\."userId" = \$\d+ AND "heavy_consensus_markets"\."cappers" >= \$\d+ AND "heavy_consensus_markets"\."outcome" IS NOT NULL$/),
  },
  {
    // The window's stored rows (id, userId, worldKey), to find the ones that no longer qualify.
    label: "Heavy Consensus stored ids",
    source: "recomputeHeavyConsensusMarkets (heavy-consensus.ts, refresh-scores cron; backfill script with no filter)",
    matches: (s) => reads(s, "heavy_consensus_markets") && (whereIs(s, /^"heavy_consensus_markets"\."gameDate" >= \$\d+$/) || whereIs(s, ALWAYS_TRUE)),
  },
  {
    label: "Heavy Consensus upsert",
    source: "recomputeHeavyConsensusMarkets (heavy-consensus.ts, refresh-scores cron / backfill --apply)",
    matches: (s) => inserts(s, "heavy_consensus_markets"),
  },
  {
    // Every user's full-game ML / spread / total picks that have started, test cappers
    // left out, from the last few Eastern dates: the bounded window (gameTime >= $n) the
    // refresh-scores cron sends nightly. The name keeps "/ backfill" so the trend's stored
    // label (query_stat_daily, and the baselines' label column) stays this exact string;
    // the backfill script has its own label below.
    label: "Heavy Consensus history (nightly / backfill)",
    source: "loadHeavyConsensusInstances (heavy-consensus.ts, refresh-scores cron, bounded window)",
    matches: (s) =>
      reads(s, "picks") && has(s, /LEFT JOIN "cappers" AS "j1" ON/) && has(s, /"j1"\."isTest" = \$\d+/) && has(s, GAME_TIME_LT) && has(s, GAME_TIME_GTE),
    expected: DAILY_FULL_HISTORY,
  },
  {
    // The same read with no lower bound: loadHeavyConsensusInstances(now, null), sent only by
    // scripts/backfill-heavy-consensus.ts (dry run and --apply). Its row count is every
    // qualifying pick in the table, so it scales with total history and is not a
    // fixed-ceiling case: MANUAL_ALL_HISTORY has no ceiling, so no row-threshold flag.
    label: "Heavy Consensus history (manual all-history backfill)",
    source: "loadHeavyConsensusInstances with no fromDate (scripts/backfill-heavy-consensus.ts, run by hand)",
    matches: (s) =>
      reads(s, "picks") && has(s, /LEFT JOIN "cappers" AS "j1" ON/) && has(s, /"j1"\."isTest" = \$\d+/) && has(s, GAME_TIME_LT) && !has(s, GAME_TIME_GTE),
    expected: MANUAL_ALL_HISTORY,
  },
  // ---- The DB Monitor's own reads and writes (db-stats-snapshot cron; query-stat-snapshots.ts) ----
  {
    // The one statement that reads the counters: pg_stat_statements LEFT JOIN query_stat_baselines,
    // prefiltered by `s.query ~ $1` and two NOT LIKE exclusions (the shape in production's own
    // pg_stat_statements, checked 2026-11-16).
    label: "DB Monitor: self-read (pg_stat_statements)",
    source: "readCurrent (query-stat-snapshots.ts, db-stats-snapshot cron)",
    matches: (s) => has(s, /FROM extensions\.pg_stat_statements s LEFT JOIN query_stat_baselines b ON b\.queryid = s\.queryid::text/),
  },
  {
    // $executeRaw sends the table name unquoted (Prisma's own writes quote it).
    label: "DB Monitor: self-write (baseline update)",
    source: "runQueryStatSnapshot (query-stat-snapshots.ts, db-stats-snapshot cron): the baseline upsert",
    matches: (s) => /^INSERT INTO "?query_stat_baselines"? /.test(s.text) && has(s, /ON CONFLICT \(queryid\) DO UPDATE/),
  },
  {
    label: "DB Monitor: self-read (baselines)",
    source: "readBaselines (query-stat-snapshots.ts, db-stats-snapshot cron)",
    matches: (s) => reads(s, "query_stat_baselines") && s.where === "",
  },
  // ---- Retired reads still in the counters ----
  {
    // A sport's whole game_results history, unordered. No current code sends it: the page and
    // zone-model.ts were removed in #398. The entry stays until pg_stat_statements drops it.
    label: "Zone model game results (removed feature)",
    source: "computeZoneModel (zone-model.ts, the admin-only /zone-model page) - removed in #398",
    matches: (s) => reads(s, "game_results") && whereIs(s, GR_SPORT_ONLY) && has(s, /"game_results"\."favTeam"/) && !has(s, /ORDER BY/),
  },
  // ---- Hybrid generator ----
  {
    // The main spread / total of every stored snapshot game on the teams a Hybrid run asks
    // about; the jsonb_path_query laterals run in Postgres. Cached per sport and Eastern day.
    label: RECENT_SWINGS_LINES_LABEL,
    source: "readStoredLines (recent-swings.ts, via getRecentSwings in the Hybrid generator)",
    // pg_stat_statements stores the literal key as a parameter (g.elem->>$6); the as-sent text has 'id'.
    matches: (s) => /^SELECT s\."fetchDate", g\.elem->>(?:'id'|\$\d+) AS "eventId"/.test(s.text) && /FROM odds_snapshots s\b/.test(s.text),
    // fetchDate 10 + event id ~32 + two team names ~36 + commenceTime ~20 + two lines and their
    // update times ~50.
    rowBytes: 150,
  },
  // ---- Import pricing: matched games only (readOddsEvents, odds-projections.ts) ----
  {
    // Full games of one (sportKey, fetchDate) row, only the ids asked for; the rest of the board stays in Postgres.
    // An import's one read per sport-day: every candidate game its declared lines can match, minus the ones the
    // per-game cache (cacheKeys.oddsEvent) already holds. pg_stat_statements stores the 'id' literal as $n.
    label: "Odds events batch read",
    source: "readOddsEvents 'batch' (odds-projections.ts), via createRequestOddsLoader's hydration (odds.ts) in every import entry point",
    matches: (s) => /^SELECT g\.ord::int AS ord, g\.elem AS game FROM odds_snapshots s\b/.test(s.text) && /g\.elem->>(?:'id'|\$\d+) = ANY\(/.test(s.text),
    // One whole game: ~13 KB for an NFL game with props, ~5 KB for a college game.
    rowBytes: 13000,
  },
  {
    // The same read for ONE game the batch did not carry: a match the declared lines' candidates missed, a game a
    // review chip forces, or a stale per-game entry's background refresh. Logged as "[odds-events] fallback read".
    // Should stay rare next to the batch read; a climbing count means the candidate filter misses real matches.
    label: "Odds events fallback read",
    source: "readOddsEvents 'fallback' (odds-projections.ts), via createRequestOddsLoader's hydration (odds.ts)",
    matches: (s) => /^SELECT g\.ord::int AS ord, g\.elem AS game FROM odds_snapshots s\b/.test(s.text) && /g\.elem->>(?:'id'|\$\d+) IN \(SELECT unnest\(/.test(s.text),
    rowBytes: 13000,
  },
  // ---- Event-level prop seeds (nfl-prop-odds.ts, nhl-goal-scorer-odds.ts) ----
  {
    // Which games, and which market keys each already carries, for a prop seed that was not handed the games in
    // memory (the 16:30 ET NHL goal-scorer cron, a refresh-odds re-run that found the row already there). One row.
    label: "Odds event summaries (prop seeds)",
    source: "readOddsEventSummaries (odds-projections.ts), via gamesForPropSeed (nfl-prop-odds.ts)",
    matches: (s) => /FROM odds_snapshots s\b/.test(s.text) && /jsonb_agg\(DISTINCT m\.mk->>(?:'key'|\$\d+)\)/.test(s.text),
    // ~1-9 KB measured on prod rows 2026-12-05..07 (NHL 1.1-3.2 KB, NFL 4.4-9.1 KB).
    rowBytes: 5000,
  },
  {
    // The seeds' write-back: fetched prop bookmakers merged into the row IN Postgres; returns the row id only.
    // Followed by revalidateTag(odds(sport, day)) in writeFetchedPropBookmakers.
    label: "Odds prop merge (write)",
    source: "odds-projections.ts mergeOddsEventBookmakers, via nfl-prop-odds.ts writeFetchedPropBookmakers",
    // (\s, not a space: keeps this matcher from reading as a write site to odds-snapshot-write-guard-acceptance-test.ts)
    matches: (s) => /^WITH u AS \(SELECT \$\d+::jsonb AS upd\) UPDATE\sodds_snapshots s\b/.test(s.text),
    rowBytes: 40,
  },
  // ---- Labelled from the 2026-12-01 admin audit (prod pg_stat_statements texts) ----
  {
    // A day's whole odds board (`data`, 0.1-1.2 MB as text; ~1.1 MB for an NFL Sunday): readSnapshotData's
    // findUnique (select data, Prisma adds id) or, before 2026-12-07, a findUnique with no select. One row per
    // call, but the widest row the app reads.
    label: "Odds snapshot full row",
    source:
      "prisma.oddsSnapshot.findUnique: readSnapshotData (odds-projections.ts) on a cache miss of getOddsForSport's today read (getOddsForSportUncached) or getPastDayOddsForSport (odds.ts). Since 2026-12-21 the import's unresolved-line recovery, the disambiguation checks and the review row's game lists read the ticker projection instead (getOddsListForSport); the import prices matched games only (readOddsEvents) and the prop seeds no longer read the row back",
    matches: (s) =>
      reads(s, "odds_snapshots") &&
      has(s, /"odds_snapshots"\."data"/) &&
      whereIs(s, /^"odds_snapshots"\."sportKey" = \$\d+ AND "odds_snapshots"\."fetchDate" = \$\d+$/),
  },
  {
    // Prisma batches findUnique calls that run concurrently into ONE statement whose WHERE is an
    // OR of (sportKey, fetchDate) pairs - one pair per call - selecting the union of their columns
    // plus the key fields. refresh-odds seeds every sport at once (Promise.all(seedOddsSnapshot)):
    // until 2026-12-03 each looked for today's row with the full-row findUnique (`data` included,
    // so the batch carries every existing row's board); since then with select { id } (the batch
    // is id + the key fields). An on-demand seed that misses for several sports in one request
    // batches the same full-row way.
    label: "Odds seed check (refresh-odds, batched)",
    source:
      "getOddsForSportUncached's existence check (odds.ts) under refresh-odds' Promise.all(seedOddsSnapshot), batched by Prisma; also concurrent on-demand seeds (full row)",
    matches: (s) =>
      reads(s, "odds_snapshots") &&
      whereIs(s, ODDS_KEY_PAIRS_OR) &&
      (has(s, /"odds_snapshots"\."data"/) || !has(s, /"odds_snapshots"\."createdAt"/)),
  },
  {
    // Same Prisma batching, of the fresh-odds gate's `select { createdAt }` read (8 bytes + the
    // key fields per row, no board): several sports' or days' rows asked for in one request.
    label: "Odds snapshot createdAt check (fresh-odds, batched)",
    source: "readSnapshotAt (fresh-odds.ts): the day's row createdAt, per sport / past day, batched by Prisma",
    matches: (s) =>
      reads(s, "odds_snapshots") &&
      whereIs(s, ODDS_KEY_PAIRS_OR) &&
      !has(s, /"odds_snapshots"\."data"/) &&
      has(s, /"odds_snapshots"\."createdAt"/),
  },
  {
    // Prisma count() over the usage log: two per Odds API call (today, month to date).
    label: "Odds API usage count",
    source: "persistOddsApiUsage (odds-api-usage.ts): today's and the month's request counts, on every Odds API call",
    matches: (s) =>
      /^SELECT COUNT\(\*\) FROM \(SELECT "odds_api_usage_log"\."id" FROM "odds_api_usage_log" WHERE "odds_api_usage_log"\."pollTimestamp" >= \$\d+ OFFSET \$\d+\) AS "sub"$/.test(s.text),
  },
  // ---- Labelled 2026-12-14 (DB CPU investigation, prod pg_stat_statements texts) ----
  {
    // The Free-plan limit check's pick count. Two shapes: Prisma's count() (before 2026-12-14, and the exact recount
    // of an account already over the limit) and countPicksForLimit's capped read (`LIMIT FREE_PICK_LIMIT + 1`; the
    // literal 1 is stored as $n).
    label: "Pick count (plan limit)",
    source: "countPicksForLimit (subscriptions.ts): getPickPlanStatus (/picks/import), canTrackPick, the Free-plan pick-write transaction",
    matches: (s) =>
      /^SELECT COUNT\(\*\) FROM \(SELECT "picks"\."id" FROM "picks" WHERE "picks"\."userId" = \$\d+ OFFSET \$\d+\) AS "sub"$/.test(s.text) ||
      /^SELECT count\(\*\)::int AS n FROM \(SELECT (?:1|\$\d+) FROM picks WHERE "userId" = \$\d+ LIMIT \$\d+::int\) c$/.test(s.text),
    rowBytes: 8,
  },
  {
    // Every 5 minutes (/api/cron/live-snapshots): per feed league, is a started pending pick in play or one graded in
    // the last half hour? None -> the run ends before anything else is read.
    label: "Live snapshots gate (readGate)",
    source: "readGate (live-snapshot-cron.ts), first read of every live-snapshots run",
    matches: (s) =>
      /^SELECT g\."sportId", g\.name, g\.live, g\.graded FROM \( SELECT s\.id AS "sportId", s\.name, EXISTS \(SELECT (?:1|\$\d+) FROM picks p WHERE p\."sportId" = s\.id AND p\.status = /.test(s.text) &&
      /\) g WHERE g\.live OR g\.graded$/.test(s.text),
    // sportId 28 + name ~8 + two booleans, at most one row per feed league.
    rowBytes: 40,
  },
  {
    // One statement: values every user's pending live picks against the run's keyed odds codes (the unnest `o`), groups
    // them per user and league, and inserts a live_snapshots row per user whose numbers moved. Returns one row of counts.
    label: "Live snapshots write (writeSnapshots)",
    source: "writeSnapshots (live-snapshot-cron.ts): the INSERT ... SELECT of a live-snapshots run that found a game in play",
    matches: (s) =>
      /^WITH o AS \( SELECT md5\(concat_ws\(chr\(\$\d+\), x\.sid, x\.h, x\.a, /.test(s.text) &&
      /\bcand AS \( SELECT p\."userId" FROM picks p WHERE p\."sportId" = ANY\(/.test(s.text) &&
      /\bINSERT INTO live_snapshots \(/.test(s.text) &&
      /RETURNING source \) SELECT \(SELECT count\(\*\) FROM pu\)::int AS users,/.test(s.text),
  },
  {
    // updateMany with a status = PENDING guard, so a pick another pass already graded matches 0 rows.
    label: "Grading status write",
    source: "gradePick's updateMany (grading.ts): a PENDING pick's result, gradedAt and fuzzy flag",
    matches: (s) =>
      /^UPDATE "picks" SET "status" = CAST\(\$\d+::text AS "PickStatus"\), "gradedAt" = \$\d+, "gradedViaFuzzyMatch" = \$\d+, "updatedAt" = \$\d+ WHERE \("picks"\."id" = \$\d+ AND "picks"\."status" = CAST\(\$\d+::text AS "PickStatus"\)\)$/.test(
        s.text
      ),
  },
  {
    // $executeRaw, one row per pick, only when the key changed (IS DISTINCT FROM).
    label: "Pick uniqueKey write",
    source: "writeKey (pick-unique-key.ts): restampUniqueKeys after the category / ML-side backfills, scripts/backfill-unique-key.ts",
    matches: (s) => /^UPDATE "?picks"? SET "uniqueKey" = \$\d+ WHERE id = \$\d+ AND "uniqueKey" IS DISTINCT FROM \$\d+$/.test(s.text),
  },
  {
    // Keyset pages on id (id > cursor, LIMIT batch) of the columns the key is computed from.
    label: "Pick uniqueKey backfill (cursor read)",
    source: "backfillUniqueKeys (pick-unique-key.ts), scripts/backfill-unique-key.ts, run by hand",
    matches: (s) =>
      reads(s, "picks") && /"picks"\."uniqueKey" FROM "picks"/.test(s.text) && has(s, /ORDER BY "picks"\."id" ASC/) && s.hasLimit && has(s, /"picks"\."id" > \$\d+/),
  },
  {
    label: "Fuzzy regrade legs",
    source: "readFuzzyGradedLegs (parlay-grading.ts), via regradeAllFuzzyMatchedLegs (grade-picks cron)",
    matches: (s) => reads(s, "legs") && has(s, /"legs"\."gradedViaFuzzyMatch" = \$\d+/) && has(s, /ORDER BY "legs"\."gameTime" DESC/),
  },
  // ---- Labelled 2026-12-07 from prod's "(unlabeled v1)" baselines (pg_stat_statements texts) ----
  {
    // One user's slate (an Eastern day's gameTime window, VOID excluded) for the Picks Pulse counts and net.
    label: "Market Pulse rows",
    source: "livePulseRowsQuery (live-pulse-rows.ts): the Live tab's Pulse card and the 5-min live-snapshots cron, per user",
    matches: (s) => /^SELECT p\.id, p\.units, p\.odds, p\.status::text AS status, p\."gameTime", CASE WHEN p\.status = /.test(s.text) && /FROM picks p JOIN sports s ON /.test(s.text),
  },
  {
    label: "Pulse chart snapshots",
    source: "readLiveSnapshotRows / its day-range twin (live-snapshots.ts): the Pulse chart's points for one user",
    matches: (s) => /s\."netCents" AS c\b/.test(s.text) && /FROM live_snapshots s JOIN users u ON u\.id = s\."userId" WHERE u\."supabaseId" = /.test(s.text),
  },
  {
    label: "Capper name decisions",
    source: "getCapperNameDecisions (capper-name-decisions.ts): the user's saved capper-name answers, on every import",
    matches: (s) => reads(s, "capper_name_decisions") && whereIs(s, /^"capper_name_decisions"\."userId" = \$\d+$/),
  },
  {
    // Distinct (home, away) of the sport's PENDING picks and MLP legs in the window: which finals persistFinalScores keeps.
    label: "Final-score team pairs",
    source: "fetchPendingPickTeamPairs (grading.ts), via persistFinalScores (grade-picks / refresh-scores crons)",
    matches: (s) => /^SELECT DISTINCT p\."homeTeam", p\."awayTeam" FROM picks p JOIN sports s ON /.test(s.text),
  },
  {
    // The ev-check cron's claims: an UPDATE ... RETURNING of the picks due a T-20 / T-2 check (the rows it then prices).
    label: "+EV claim (T-20)",
    source: "claimDuePicks (ev-check.ts, ev-check cron): picks due their T-20 check, claimed and returned",
    matches: (s) => /^UPDATE "picks" p SET "evT20DoneAt" = \$\d+ FROM "sports" s WHERE /.test(s.text) && /\bRETURNING\b/.test(s.text),
    rowBytes: 200,
  },
  {
    label: "+EV claim (T-2)",
    source: "claimDuePicks (ev-check.ts, ev-check cron): picks due their T-2 check, claimed and returned",
    matches: (s) => /^UPDATE "picks" p SET "evT2DoneAt" = \$\d+, "evT20DoneAt" = COALESCE\(/.test(s.text) && /\bRETURNING\b/.test(s.text),
    rowBytes: 200,
  },
  {
    // One row per pick whose stored +EV value changed (writeBack skips the no-op ones); each column set is its own text.
    label: "+EV write-back",
    source: "writeEvUpdate (ev-check.ts), via writeBack in the ev-check cron",
    matches: (s) => /^UPDATE "picks" SET "ev\w+" = \$\d+(?:, "ev\w+" = \$\d+)* WHERE "id" = \$\d+ AND "gameTime" > now\(\)$/.test(s.text),
  },
  {
    label: "Feed health upsert",
    source: "feedSyncUpsertSql (feed-syncs.ts): one statement per cron run's batch of feed outcomes (ops console Feed health)",
    matches: (s) => s.text.startsWith("INSERT INTO feed_syncs "),
  },
  {
    label: "Team profiles season finals",
    source: "writeTeamProfiles (team-profiles.ts): a league's regular-season finals with scores",
    matches: (s) =>
      reads(s, "team_game_lines") && has(s, /"team_game_lines"\."season" = \$\d+/) && has(s, /"team_game_lines"\."seasonType" = \$\d+/) && has(s, /"team_game_lines"\."status" = \$\d+/),
  },
  {
    label: "My Parlays tickets",
    source: "readMyParlays (my-parlays.ts): the user's recent sent tickets, newest first",
    matches: (s) => reads(s, "sent_parlays") && has(s, /"sent_parlays"\."userId" = \$\d+ AND "sent_parlays"\."sentAt" >= /) && has(s, /ORDER BY "sent_parlays"\."number" DESC/),
  },
  {
    // Prisma's nested `legs` select: one IN-list statement per ticket count (grouped as one row by the monitor read).
    label: "My Parlays legs",
    source: "readMyParlays (my-parlays.ts): the legs of the tickets above, by ticket id",
    matches: (s) => reads(s, "sent_parlay_legs") && has(s, /"sent_parlay_legs"\."sentParlayId" IN \(/) && has(s, /ORDER BY "sent_parlay_legs"\."legIndex" ASC/),
  },
  {
    label: "Sent-leg grading (due legs)",
    source: "readDueSentLegs (sent-parlay-grading.ts, grade-picks cron): a league's PENDING My Parlays legs whose game started",
    matches: (s) =>
      reads(s, "sent_parlay_legs") && has(s, /"sent_parlay_legs"\."status" = CAST\(/) && has(s, /"sent_parlay_legs"\."leagueName" = \$\d+/) && has(s, /"sent_parlay_legs"\."gameTime" >= /),
  },
  {
    label: "Odds API usage log insert",
    source: "persistOddsApiUsage (odds-api-usage.ts): one row per Odds API call",
    matches: (s) => s.text.startsWith('INSERT INTO "odds_api_usage_log" '),
  },
  {
    // The import's duplicate check: the user's picks by the pasted picks' cappers and sports, in their gameTime span.
    label: "Import duplicate check",
    source: "existingPicksWhere (duplicate-db-match.ts), via importPicksForUser (bulk-import-core.ts)",
    matches: (s) =>
      reads(s, "picks") && has(s, USER_EQ) && has(s, CAPPER_IN) && has(s, /"picks"\."sportId" IN \(/) && has(s, GAME_TIME_GTE) && has(s, /"picks"\."gameTime" <= /),
  },
  {
    // Prisma's nested userOverrides select: the enabled overrides of the flags read.
    label: "Feature flag overrides",
    source: "loadFeatureFlagSnapshot (feature-flags.ts; 60 s cache) - the sidebar's flag snapshot",
    matches: (s) => reads(s, "feature_flag_user_overrides") && has(s, /"feature_flag_user_overrides"\."enabled" = \$\d+/) && has(s, /"feature_flag_user_overrides"\."flagKey" IN \(/),
  },
  {
    label: "Active recipients (import fan-out)",
    source: "getActiveRecipientIds (pick-recipients.ts): one per import, uncached so a pause applies at once",
    matches: (s) => reads(s, "pick_recipients") && whereIs(s, /^"pick_recipients"\."sourceUserId" = \$\d+ AND "pick_recipients"\."status" = CAST/),
  },
  {
    label: "Prop line exact read",
    source: "exactLine (nba-prop-odds.ts prop-line store): one fetched line's books, for prop pricing",
    matches: (s) =>
      reads(s, "odds_prop_lines") && has(s, /"odds_prop_lines"\."fetchId" = \$\d+ AND "odds_prop_lines"\."side" = \$\d+ AND "odds_prop_lines"\."point" = \$\d+/),
  },
  // ---- Swap modal Hedge lines (swap-market-lines.ts) ----
  {
    // The import's newest pre-game listing trimmed in Postgres to one book's h2h / spreads / totals per upcoming game.
    // Shared-cached per sport for 10 minutes, so at most ~6 reads an hour per sport fleet-wide.
    label: "Swap market lines (fresh listing)",
    source: "readTrimmed (swap-market-lines.ts), via addHedgeMarketLines in loadGeneratorSnapshot",
    matches: (s) => has(s, /FROM \(SELECT data, "fetchedAt" FROM odds_fresh_fetches WHERE "sportKey" = \$\d+/),
    rowBytes: 400,
  },
  // ---- Labelled 2026-12-08 (DB CPU investigation, prod pg_stat_statements texts) ----
  // The page bundles return ONE jsonb row whose size depends on the user (the dashboard's units series alone is up
  // to 2,000 points), and no prod size was measured, so they carry no rowBytes: the estimate is DEFAULT_ROW_BYTES
  // per call, a floor. The three odds_snapshots summaries below do carry measured sizes: their result is a jsonb
  // built FROM s.data, so without one the estimator counted each as a whole ~281 KB board.
  {
    // The /dashboard summary in one statement: pooled ALL-window totals, category tiles, the newest 10 picks,
    // pending counts, the weekly trend and the roster trend (the downsampled units series left it on 2026-12-28,
    // with the dashboard's Performance chart). In pg_stat_statements
    // the pooled NULL::text capperId is stored as $n::text.
    label: "Dashboard summary bundle",
    source: "buildDashboardBundleQuery (dashboard-summary.ts), via getDashboardSummary (/dashboard; cachedByTag 60 s, dashboard tag)",
    matches: (s) =>
      /^WITH w\(win, wstart, wend\) AS \(VALUES /.test(s.text) &&
      // The all-time totals: their own CTE (before 2026-12-14) or read from the one `scan` that also counts the
      // weekly posted picks (dashboardScanSelect, then `totals` reads it).
      // From 2026-12-21 the totals read the daily scoreboard (scoreboardWindowTotalsSelect, no `scan`).
      (/\), totals AS \( SELECT u\.cid AS "capperId", u\.win AS "window",/.test(s.text) ||
        /\), totals AS \( SELECT (?:NULL|\$\d+)::text AS "capperId",/.test(s.text) ||
        (/\), scan AS \( SELECT count\(\*\)::int AS "nPicks",/.test(s.text) && /\), totals AS \( SELECT (?:NULL|\$\d+)::text AS "capperId", (?:'ALL'|\$\d+)::text AS "window", sc\."nPicks",/.test(s.text))) &&
      /\bpending AS \(/.test(s.text) &&
      /\bweekly AS \(/.test(s.text),
  },
  {
    // The /dashboard's capper panels in one statement: hottest / coldest streaks, falling off, last-20 form and
    // the league savant (whose season check reads game_results and, out of season, one odds_snapshots row in
    // Postgres). Runs in parallel with the summary bundle on every uncached /dashboard load.
    label: "Dashboard capper panels",
    source: "buildCapperPanelsQuery (capper-panels.ts), via getCapperPanels (/dashboard; cachedByTag 60 s, dashboard tag)",
    matches: (s) =>
      /^WITH roster AS \(SELECT id, name, "colorTag", "isFavorite" FROM cappers WHERE "userId" = \$\d+ AND NOT "isTest"\), hot AS \(/.test(s.text) &&
      /\bsv_feed AS \(/.test(s.text),
  },
  {
    // The /cappers list in one statement (window totals per capper, the leaderboard rows, stat cards). The window
    // VALUES list and the page's filters change the parameter count, so prod holds several variants of it.
    label: "/cappers page bundle",
    source: "loadCappersPageBundle (cappers-page-aggregates.ts), via getCappersPageData (/cappers; cachedByTag 60 s, dashboard tag)",
    matches: (s) =>
      /^WITH w\(win, wstart, wend\) AS \(VALUES /.test(s.text) &&
      /\), roster AS \(SELECT id, name, "colorTag", "isFavorite", "createdAt" FROM cappers WHERE "userId" = \$\d+ AND NOT "isTest"\), ut AS \(/.test(s.text),
  },
  {
    // Each game's id, teams and start, projected in Postgres from the day's board.
    label: "Ticker odds (game list projection)",
    source:
      "getTickerOddsUncached (odds.ts), via getTickerOddsForSport: the layout ticker and getOddsListForSport (import recovery, disambiguation checks, review game lists), shared cache per sport and day (600 s, odds tag)",
    matches: (s) =>
      /^SELECT COALESCE\( ?\(SELECT jsonb_agg\( ?jsonb_build_object\( ?(?:'id'|\$\d+), g\.elem->>(?:'id'|\$\d+), (?:'homeTeam'|\$\d+), g\.elem->>/.test(s.text) &&
      /\) AS games FROM odds_snapshots s WHERE s\."sportKey" = \$\d+ AND s\."fetchDate" = \$\d+$/.test(s.text),
    // Measured on prod 2026-12-08 over the last 7 days' 35 rows: avg 3,146 B, max 17,461 B (a full NCAAB slate).
    rowBytes: 3146,
  },
  {
    // id + commenceTime of each game, one row per fetchDate asked for.
    label: "Odds game stubs (id + start)",
    source: "getOddsGameStubs (odds.ts): backfillOddsForSport (backfill-odds cron, every 4 h, per sport) and the CFL score-window gate",
    matches: (s) =>
      /^SELECT s\."fetchDate", COALESCE\( ?\(SELECT jsonb_agg\(jsonb_build_object\((?:'id'|\$\d+), g->>/.test(s.text) &&
      /FROM odds_snapshots s WHERE s\."sportKey" = \$\d+ AND s\."fetchDate" = ANY\(/.test(s.text),
    // Measured on prod 2026-12-08 over the same 35 rows: avg 1,750 B, max 9,502 B (fetchDate included).
    rowBytes: 1750,
  },
  {
    // Every top-level field of each game, its bookmakers trimmed in Postgres to the first book plus the first one
    // carrying each of h2h / spreads / totals, with only those three markets kept.
    label: "Board odds projection (/live, game page, import list)",
    source:
      "getBoardGamesProjection (odds-projections.ts), via getBoardOddsWithSource / readPastDayList / getYesterdayOddsForSport (odds.ts): shared cache per sport and day (until Eastern midnight, odds tag)",
    matches: (s) =>
      // The second key dropped (sharpBookmakers) is optional: statements recorded before Pinnacle was stored lack it.
      /^SELECT COALESCE\( ?\(SELECT jsonb_agg\( ?\(g\.elem - (?:'bookmakers'|\$\d+)(?: - (?:'sharpBookmakers'|\$\d+))?\) \|\| jsonb_build_object\(/.test(s.text) &&
      /\bseen_h2h\b/.test(s.text) &&
      /FROM odds_snapshots s WHERE s\."sportKey" = \$\d+ AND s\."fetchDate" = \$\d+$/.test(s.text),
    // Measured on prod 2026-12-08 over today's and yesterday's 10 rows: avg 18,616 B, max 44,922 B (NCAAB).
    rowBytes: 18616,
  },
];

// ---------------------------------------------------------------------------
// FIXED vs PER-USER (item I)
// ---------------------------------------------------------------------------
//
// FIXED: work that does not grow with the number of users - crons over games, odds, rosters, reference reads cached
// fleet-wide. PER-USER: grows with users (one user's page or import, or a cron pass over every user's picks / legs,
// whose rows scale with the users' picks). UNCLASSIFIABLE: no label, or a one-off (a migration, a manual backfill, a
// removed feature) that is not recurring traffic. db-monitor-acceptance-test.ts pins that every label is classified.
export type StatementScope = "fixed" | "per-user" | "unclassifiable";

const FIXED_LABELS = [
  "Grading sport lookup",
  "Game results window",
  "Fuzzy gate: last OK run",
  "Fuzzy gate: new finals",
  "Game results by externalId",
  "Game results linescore by id",
  "Final-score state",
  "Final-score write (new/changed)",
  "Odds for tendencies",
  "Tendency game results",
  "Tendency upsert",
  "Tendencies by sport",
  "Tendency snapshot upsert",
  "Tendency history (model)",
  "Tendency history (batch)",
  "Game observations (model)",
  "Decay-delta persisted ids",
  "Team record snapshot",
  "Situational snapshot upsert",
  "NFL situational rates read",
  "NFL team stat upsert",
  "Roster cache (grading / import recovery)",
  "Roster refresh diff",
  "NFL roster names (bulk import)",
  "Platform rates recompute",
  "Platform rates read",
  "Heavy Consensus stored ids",
  "Heavy Consensus upsert",
  "DB Monitor: self-read (pg_stat_statements)",
  "DB Monitor: self-write (baseline update)",
  "DB Monitor: self-read (baselines)",
  RECENT_SWINGS_LINES_LABEL,
  "Odds event summaries (prop seeds)",
  "Odds prop merge (write)",
  "Odds snapshot full row",
  "Odds seed check (refresh-odds, batched)",
  "Odds snapshot createdAt check (fresh-odds, batched)",
  "Odds API usage count",
  "Live snapshots gate (readGate)",
  "Final-score team pairs",
  "Feed health upsert",
  "Team profiles season finals",
  "Odds API usage log insert",
  "Feature flag overrides",
  "Prop line exact read",
  "Swap market lines (fresh listing)",
  "Swap prop hedge stored lines",
  "Swap prop hedge seeded props",
  "Ticker odds (game list projection)",
  "Odds game stubs (id + start)",
  "Board odds projection (/live, game page, import list)",
];

const UNCLASSIFIABLE_LABELS = [
  "Migrate deploy (build-time)",
  "Heavy Consensus history (manual all-history backfill)",
  "Zone model game results (removed feature)",
  "Pick uniqueKey write",
  "Pick uniqueKey backfill (cursor read)",
];

// Everything else in STATEMENT_LABELS is PER-USER; the test lists them so a new label has to be placed on purpose.
const SCOPE_BY_LABEL = new Map<string, StatementScope>([
  ...FIXED_LABELS.map((l): [string, StatementScope] => [l, "fixed"]),
  ...UNCLASSIFIABLE_LABELS.map((l): [string, StatementScope] => [l, "unclassifiable"]),
]);

export function scopeFor(label: string | null): StatementScope {
  if (label === null) return "unclassifiable";
  return SCOPE_BY_LABEL.get(label) ?? (STATEMENT_LABELS.some((l) => l.label === label) ? "per-user" : "unclassifiable");
}

export function labelEntryFor(s: StatementShape): StatementLabel | null {
  return STATEMENT_LABELS.find((l) => l.matches(s)) ?? null;
}

export function labelFor(s: StatementShape): string | null {
  return labelEntryFor(s)?.label ?? null;
}

// The expected-heavy allowance for a label, if it has one.
export function expectedFor(label: string | null): ExpectedHeavy | null {
  return (label && STATEMENT_LABELS.find((l) => l.label === label)?.expected) || null;
}

// ---------------------------------------------------------------------------
// Red flags
// ---------------------------------------------------------------------------

export type RedFlagCode = "RETIRED_A" | "RETIRED_B" | "RETIRED_C" | "UNLABELED_FULL_ROW" | "ROW_THRESHOLD";
export type RedFlag = { code: RedFlagCode; reason: string };

// Retired shape C was a WHERE on userId and nothing else (getPickRowsForStats:
// the user's whole history). Requiring "nothing else" is what keeps it apart
// from capper comparison, which is also userId + ORDER BY gameTime with no
// bound or LIMIT but is scoped to one capper on purpose.
function whereIsUserIdOnly(where: string): boolean {
  return /^"picks"\."userId" = \$\d+$/.test(where.replace(/[()]/g, "").trim());
}

export function redFlagsFor(s: StatementShape, label: string | null, avgRows: number, threshold: number): RedFlag[] {
  const flags: RedFlag[] = [];
  const picks = touchesPicks(s);

  if (picks && isFullRowPicks(s) && has(s, USER_EQ) && has(s, CAPPER_IN) && !s.hasGameTimeBound) {
    flags.push({ code: "RETIRED_A", reason: "Retired shape A: full-row picks by userId + capperId IN, no date bound (fetchPicksByCapper, replaced in #130)" });
  }
  const join = /\bFROM "picks" LEFT JOIN "sports" AS "(\w+)"/.exec(s.text);
  if (join && new RegExp(`"${join[1]}"\\."name" = `).test(s.text) && !s.hasGameTimeBound) {
    flags.push({ code: "RETIRED_B", reason: "Retired shape B: picks LEFT JOIN sports on sport name, no date bound (raw getSportCategoryPanelData, replaced in #128)" });
  }
  if (picks && whereIsUserIdOnly(s.where) && has(s, ORDER_GAME_TIME) && !s.hasGameTimeBound && !s.hasLimit) {
    flags.push({ code: "RETIRED_C", reason: "Retired shape C: picks by userId alone, ORDER BY gameTime, no date bound or LIMIT (getPickRowsForStats, replaced in #142)" });
  }
  if (!label && picks && isFullRowPicks(s)) {
    flags.push({ code: "UNLABELED_FULL_ROW", reason: `Unlabeled full-row picks read (${s.picksColumnsSelected} columns)` });
  }
  // An expected-heavy read is held to its own ceiling instead of the threshold.
  const expected = expectedFor(label);
  if (expected) {
    if (avgRows > expected.maxAvgRows) {
      flags.push({
        code: "ROW_THRESHOLD",
        reason: `Averages ${formatNumber(Math.round(avgRows))} rows/call, above its expected-read ceiling of ${formatNumber(expected.maxAvgRows)}`,
      });
    }
  } else if (avgRows > threshold) {
    flags.push({ code: "ROW_THRESHOLD", reason: `Averages ${formatNumber(Math.round(avgRows))} rows/call (threshold ${formatNumber(threshold)})` });
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Byte estimate
// ---------------------------------------------------------------------------

// Measured production widths: avg(coalesce(octet_length(col::text), 0)) per column, one
// aggregate statement per table on supabase-prod, 2026-12-01. Picks: gameTime in the last 60
// days (31,783 rows); game_results: gameDate in the last 30 days (1,636); odds_snapshots and
// parlay_generator_runs: created in the last 7 days (35 / 214); other tables: every row. A NULL
// counts as 0. This is the text a column costs on the wire, without the protocol's ~4 bytes of
// framing per field, so the totals stay an estimate.
export const COLUMN_BYTES: Record<string, Record<string, number>> = {
  picks: {
    id: 25, userId: 25, capperId: 28.3, sportId: 25, leagueId: 0, homeTeam: 17.1, awayTeam: 17.3, betType: 7.3, betDetail: 21.5,
    odds: 3.9, sportsbook: 0, units: 1, datePosted: 22.9, gameTime: 19, notes: 0, status: 3.6, createdAt: 22.9, updatedAt: 22.9,
    line: 2.1, period: 9, gradedAt: 22.3, gradedViaFuzzyMatch: 4.9, pickedSide: 2.7, mlFavoredSide: 0.9, playerName: 1.9,
    propMarket: 1.1, gameNumber: 0, category: 9.1, categoryVersion: 1, oddsSource: 6.1, postedLine: 1.8, oddsCapturedAt: 14.7,
    oddsBook: 4, oddsNullReason: 1.2, isRecipientCopy: 4.5, sourcePickId: 12.9, uniqueKey: 84.5, enteredLive: 5, evImportPct: 0.1,
    evCurrentPct: 0.1, evClosePct: 0, evFairProb: 0.1, evSource: 0.1, evStatus: 0.1, evSharpLine: 0, evSharpOdds: 0,
    evCheckedAt: 0.1, evT20DoneAt: 0.2, evT2DoneAt: 0.2, evAlertedAt: 0, evUnavailableReason: 0, maxStake: 5,
  },
  cappers: {
    id: 30.3, userId: 25, name: 10.4, photoUrl: 0, source: 5, customSource: 13.9, notes: 0, isFavorite: 4.9, sportSpecialization: 0,
    colorTag: 0, createdAt: 22.9, updatedAt: 22.9, isTest: 5,
  },
  game_results: {
    id: 25, sportKey: 17.2, externalId: 9, homeTeam: 18.3, awayTeam: 18.7, homeScore: 2, awayScore: 2, gameDate: 19, createdAt: 22.9,
    firstFiveAwayScore: 1.5, firstFiveHomeScore: 1.5, firstInningAwayScore: 0, firstInningHomeScore: 0, favTeam: 10.6, lineSource: 7.9,
    totalLine: 2.5, inningsJson: 0, quartersJson: 3.6, scoringPlaysJson: 8, homeTurnovers: 0, awayTurnovers: 0, linescoreJson: 73.8,
    isPreseason: 5, gameNumber: 0,
  },
  users: { id: 25, email: 21.3, name: 12.2, profilePictureUrl: 81.9, themePreference: 4.5, createdAt: 22.9, updatedAt: 22.8, supabaseId: 34.8 },
  sports: { id: 25.8, name: 3.9 },
  leagues: { id: 25, name: 4.5, sportId: 25 },
  odds_snapshots: { id: 25, sportKey: 17, fetchDate: 10, data: 281059.4, createdAt: 22.9 },
  nfl_roster_players: { id: 25, espnPlayerId: 7, fullName: 13.1, firstName: 5.3, lastName: 6.7, team: 16.7, position: 2, createdAt: 22.9, updatedAt: 22.9, active: 4.1, removedAt: 1.4 },
  nba_roster_players: { id: 25, espnPlayerId: 6.9, fullName: 13.2, firstName: 5.4, lastName: 6.8, team: 15.7, position: 1, createdAt: 22.9, updatedAt: 22.9, active: 4.2, removedAt: 4.1 },
  nhl_roster_players: { id: 25, espnPlayerId: 6.8, fullName: 13.3, firstName: 5.3, lastName: 7.1, team: 16.4, position: 1.3, createdAt: 22.9, updatedAt: 22.9, active: 4.1, removedAt: 2.6 },
  mlb_roster_players: { id: 25, mlbPlayerId: 6, fullName: 12.8, firstName: 5.3, lastName: 6.4, team: 16.1, position: 1.4, createdAt: 22.9, updatedAt: 22.9, active: 4.2, removedAt: 4.2 },
  legs: {
    id: 25, parlayBetId: 25, legIndex: 1, sportId: 25, leagueId: 0, homeTeam: 16.5, awayTeam: 16.2, betType: 8, betDetail: 13.2, odds: 4.3,
    line: 1, period: 9, gameTime: 19, status: 3.5, gradedAt: 23, gradedViaFuzzyMatch: 5, createdAt: 23, updatedAt: 23,
  },
  heavy_consensus_markets: {
    id: 25, userId: 25, worldKey: 65.5, sport: 3.7, gameDate: 10, gameTime: 19, market: 7, heavySide: 4, cappers: 1.3, heavyCappers: 1.3,
    sharePct: 2.4, band: 4.1, outcome: 3.4, computedAt: 23,
  },
  parlay_generator_runs: {
    id: 25, userId: 25, createdAt: 22.9, mode: 8.2, trigger: 6.7, origin: 6, scoringVersion: 65, settings: 211, stages: 474.5, reasons: 3510,
    errors: 0, extras: 22506.6, detail: 18525.7, detailTruncated: 5, traceFailed: 5, durationMs: 2.9,
  },
  team_tendency_snapshots: {
    id: 25, sportKey: 19.4, teamName: 18.1, snapshotDate: 10, favWins: 1.1, favLosses: 1.1, favPushes: 1, dogWins: 1.1, dogLosses: 1.1,
    dogPushes: 1, overCount: 1.1, underCount: 1.1, totalPushCount: 1, sourceId: 19, scope: 6, createdAt: 22.9,
  },
};

// A whole row of each measured table (what SELECT * or t.* returns).
export const TABLE_ROW_BYTES: Record<string, number> = Object.fromEntries(
  Object.entries(COLUMN_BYTES).map(([t, cols]) => [t, Math.round(Object.values(cols).reduce((a, b) => a + b, 0))])
);
// A column of a measured table that isn't in its map (added after 2026-12-01).
const UNMEASURED_COLUMN_BYTES = 8;
// Prisma count(): one bigint.
const COUNT_ROW_BYTES = 8;
export const DEFAULT_ROW_BYTES = 200;

// Words that can follow a table name after FROM / JOIN and are not its alias.
const NOT_AN_ALIAS = new Set(
  "WHERE LEFT RIGHT INNER OUTER FULL CROSS JOIN ON USING GROUP ORDER LIMIT OFFSET HAVING WINDOW UNION EXCEPT INTERSECT LATERAL NATURAL AS SELECT WITH SET RETURNING VALUES FOR".split(" ")
);

// alias -> table for every FROM / JOIN in the statement (a table is also its own alias).
function aliasMap(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const x of text.matchAll(/\b(?:FROM|JOIN)\s+"?([A-Za-z_]\w*)"?(?:\s+(?:AS\s+)?"?([A-Za-z_]\w*)"?)?/gi)) {
    const table = x[1];
    if (NOT_AN_ALIAS.has(table.toUpperCase())) continue;
    m.set(table, table);
    if (x[2] && !NOT_AN_ALIAS.has(x[2].toUpperCase())) m.set(x[2], table);
  }
  return m;
}

// What the statement sends back per row: the outermost SELECT list, or a write's RETURNING
// list; null for a write with no RETURNING (it returns nothing but a count).
function resultList(s: StatementShape): string | null {
  if (/^SELECT\b/i.test(s.text)) {
    const from = s.text.length - s.tail.length;
    return from > 0 ? s.text.slice(0, from) : s.text;
  }
  if (/^(?:INSERT|UPDATE|DELETE)\b/i.test(s.text)) {
    const r = topLevelIndexOf(s.text, "RETURNING");
    return r >= 0 ? s.text.slice(r) : null;
  }
  return "";
}

export type ColumnRef = { table: string; column: string };

// The table columns the result list names, qualified ("picks"."id", p."capperId", c.name) or,
// when the statement reads one table, bare. Expressions over CTEs or JSON aren't table columns.
export function selectedColumns(s: StatementShape): ColumnRef[] {
  const list = resultList(s);
  if (!list) return [];
  const aliases = aliasMap(s.text);
  const out: ColumnRef[] = [];
  for (const m of list.matchAll(/(?:"([A-Za-z_]\w*)"|\b([A-Za-z_]\w*))\.(?:"([A-Za-z_]\w*)"|([A-Za-z_]\w*))/g)) {
    const table = aliases.get(m[1] ?? m[2]);
    if (table && COLUMN_BYTES[table]) out.push({ table, column: m[3] ?? m[4] });
  }
  // Bare names: only for a statement with one known table and no qualified column.
  if (out.length === 0 && s.primaryTable && COLUMN_BYTES[s.primaryTable] && s.tables.length === 1) {
    const cols = COLUMN_BYTES[s.primaryTable];
    for (const m of list.matchAll(/(?<![.\w"])"?([A-Za-z_]\w*)"?(?![\w"(.])/g)) if (m[1] in cols) out.push({ table: s.primaryTable, column: m[1] });
  }
  return out;
}

// Columns whose values run to kilobytes: the odds board, game_results' *Json details and the
// generator trace. A statement that sends one back gets the "Wide column" marker.
export function isWideColumn(c: ColumnRef): boolean {
  return (
    (c.table === "odds_snapshots" && c.column === "data") ||
    (c.table === "game_results" && /Json$/.test(c.column)) ||
    (c.table === "parlay_generator_runs" && c.column === "detail")
  );
}

export function wideColumnsFor(s: StatementShape): string[] {
  const resultHasStar = /(?:^|[\s,.])\*(?:\s|,|$)/.test(resultList(s) ?? "");
  const cols = selectedColumns(s);
  // SELECT * / t.* of a table that has a wide column sends it too.
  if (resultHasStar && s.primaryTable && COLUMN_BYTES[s.primaryTable]) {
    for (const column of Object.keys(COLUMN_BYTES[s.primaryTable])) cols.push({ table: s.primaryTable, column });
  }
  return Array.from(new Set(cols.filter(isWideColumn).map((c) => `${c.table}.${c.column}`)));
}

// Bytes per returned row:
//  1. the label's own rowBytes (raw SQL whose result isn't table columns);
//  2. a write without RETURNING sends nothing back: 0;
//  3. Prisma count(): one number;
//  4. the measured widths of the columns the result list names;
//  5. SELECT * of a measured table: its whole row;
//  6. otherwise DEFAULT_ROW_BYTES.
export function rowBytesFor(s: StatementShape, label: string | null): number {
  const own = label ? STATEMENT_LABELS.find((l) => l.label === label)?.rowBytes : undefined;
  if (own !== undefined) return own;
  const list = resultList(s);
  if (list === null) return 0;
  if (/^SELECT COUNT\(\*\) FROM \(/i.test(s.text)) return COUNT_ROW_BYTES;
  const cols = selectedColumns(s);
  if (cols.length) return Math.round(cols.reduce((n, c) => n + (COLUMN_BYTES[c.table][c.column] ?? UNMEASURED_COLUMN_BYTES), 0));
  if (/(?:^|[\s,.])\*(?:\s|,|$)/.test(list) && s.primaryTable && TABLE_ROW_BYTES[s.primaryTable]) return TABLE_ROW_BYTES[s.primaryTable];
  return DEFAULT_ROW_BYTES;
}

// The same column widths, keyed "table.column", for the SQL-side ranking in
// server/data/db-monitor.ts (it picks the candidate statements before their text is read).
export function columnBytesForSql(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [t, cols] of Object.entries(COLUMN_BYTES)) for (const [c, b] of Object.entries(cols)) out[`${t}.${c}`] = b;
  return out;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

// pg_stat_statements already replaces every literal with $n, so the text should
// never carry a user id, email or parameter value. This is the backstop for
// anything it couldn't normalize: a quoted literal that looks like an email, a
// cuid, a uuid or a long number is masked.
const SENSITIVE_LITERAL = /'(?:[^'@\s]+@[^'\s]+|c[a-z0-9]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{6,})'/gi;

export function redactLiterals(sql: string): string {
  return sql.replace(SENSITIVE_LITERAL, "'<redacted>'");
}

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

// variants: how many pg_stat_statements entries the monitor read grouped into this one (IN-list lengths; 1 if absent).
export type RawStatement = { queryid: string; query: string; calls: number; rows: number; totalExecMs: number; variants?: number };
export type RawSnapshot = {
  statsReset: Date | null;
  dealloc: number;
  totalRows: number;
  statementCount: number;
  // Over EVERY public-table statement, not just the pool: rows and total execution ms (coverage of the breakdown).
  rowsAll?: number;
  execAll?: number;
  estAll?: number;
  // Distinct users with a live_snapshots row since the stats reset's Eastern day (server/data/db-monitor.ts).
  activeUsers?: number;
  // The candidates: loadDbMonitorSnapshot reads more than TOP_STATEMENT_LIMIT (ranked in SQL),
  // and buildMonitorView keeps the top TOP_STATEMENT_LIMIT by its own measure.
  top: RawStatement[];
};

// How the Live list is ranked: estimated bytes sent (the default) or rows returned.
export type MonitorSort = "bytes" | "rows";
export const DEFAULT_MONITOR_SORT: MonitorSort = "bytes";

export function parseMonitorSort(param: string | string[] | undefined): MonitorSort {
  return (Array.isArray(param) ? param[0] : param) === "rows" ? "rows" : DEFAULT_MONITOR_SORT;
}

export type MonitorRow = {
  queryid: string;
  label: string | null;
  // The expected-heavy note ("expected (daily cron, full history)") when the
  // label has one and the row stayed under its ceiling.
  expected: string | null;
  calls: number;
  rows: number;
  avgRows: number;
  totalExecMs: number;
  text: string;
  // Estimated bytes per returned row (rowBytesFor) and in total (rows x rowBytes).
  rowBytes: number;
  estBytes: number;
  // "table.column" for each wide column the statement sends back. A marker, not a red flag:
  // some of these reads are wide by design (a linescore by id), so it doesn't raise the dot.
  wide: string[];
  flags: RedFlag[];
  // pg_stat_statements entries grouped into this row (Prisma IN-list lengths); 1 = no grouping.
  variants: number;
  scope: StatementScope;
};

export type ScopeTotals = { statements: number; rows: number; estBytes: number; execMs: number };

// Item I: the pool's rows and estimated bytes by class, and a straight-line projection to 10k active users.
export type ScopeBreakdown = {
  fixed: ScopeTotals;
  perUser: ScopeTotals;
  unclassifiable: ScopeTotals;
  // Share of ALL public-table rows the pool (and so this breakdown) covers; null when the snapshot has no total.
  rowCoverage: number | null;
  activeUsers: number | null;
  // Days the counters cover (since the stats reset); null when the reset time is unknown.
  days: number | null;
  // Bytes per day: FIXED, and PER-USER per active user. Null when days (or active users) are unknown / zero.
  fixedPerDay: number | null;
  perUserPerActiveUserPerDay: number | null;
  // fixedPerDay + perUserPerActiveUserPerDay x PROJECTION_USERS, per day and per 30-day month.
  projectedPerDay: number | null;
  projectedPerMonth: number | null;
};

export const PROJECTION_USERS = 10_000;
export const TOP_BY_EXEC = 10;

export type MonitorView = {
  statsReset: Date | null;
  sinceResetMs: number | null;
  // When the counters were read: the end of the window the totals cover.
  windowEnd: Date;
  dealloc: number;
  totalRows: number;
  statementCount: number;
  estBytesTop: number;
  threshold: number;
  sort: MonitorSort;
  rows: MonitorRow[];
  flaggedCount: number;
  // Item J: the pool's top TOP_BY_EXEC by total execution time (the SQL adds the top EXEC_POOL by time to the pool).
  topByExec: MonitorRow[];
  execAll: number | null;
  scopes: ScopeBreakdown;
};

function emptyTotals(): ScopeTotals {
  return { statements: 0, rows: 0, estBytes: 0, execMs: 0 };
}

export function buildScopeBreakdown(all: MonitorRow[], raw: Pick<RawSnapshot, "rowsAll" | "activeUsers">, sinceResetMs: number | null): ScopeBreakdown {
  const totals: Record<StatementScope, ScopeTotals> = { fixed: emptyTotals(), "per-user": emptyTotals(), unclassifiable: emptyTotals() };
  for (const r of all) {
    const t = totals[r.scope];
    t.statements++;
    t.rows += r.rows;
    t.estBytes += r.estBytes;
    t.execMs += r.totalExecMs;
  }
  const poolRows = all.reduce((sum, r) => sum + r.rows, 0);
  const days = sinceResetMs !== null && sinceResetMs > 0 ? sinceResetMs / 86_400_000 : null;
  const activeUsers = raw.activeUsers ?? null;
  const fixedPerDay = days ? totals.fixed.estBytes / days : null;
  const perUserPerActiveUserPerDay = days && activeUsers ? totals["per-user"].estBytes / days / activeUsers : null;
  const projectedPerDay = fixedPerDay !== null && perUserPerActiveUserPerDay !== null ? fixedPerDay + perUserPerActiveUserPerDay * PROJECTION_USERS : null;
  return {
    fixed: totals.fixed,
    perUser: totals["per-user"],
    unclassifiable: totals.unclassifiable,
    rowCoverage: raw.rowsAll ? Math.min(1, poolRows / raw.rowsAll) : null,
    activeUsers,
    days,
    fixedPerDay,
    perUserPerActiveUserPerDay,
    projectedPerDay,
    projectedPerMonth: projectedPerDay !== null ? projectedPerDay * 30 : null,
  };
}

// The monitor's own statements (the db-stats-snapshot cron's pg_stat_statements read,
// its query_stat_baselines / query_stat_daily reads and writes): bookkeeping, not app
// traffic, so they never appear in the list or raise a flag. loadDbMonitorSnapshot
// also leaves them out of its top-N in SQL, so the list stays full; this is the
// backstop for a snapshot read some other way.
export function isMonitorSelfStatement(s: StatementShape, label: string | null): boolean {
  return (
    (label !== null && label.startsWith("DB Monitor: self-")) ||
    /\bpg_stat_statements\b/.test(s.text) ||
    /\bquery_stat_(?:baselines|daily)\b/.test(s.text)
  );
}

export function buildMonitorView(raw: RawSnapshot, threshold: number, now: Date, sort: MonitorSort = DEFAULT_MONITOR_SORT): MonitorView {
  const all = raw.top.flatMap((st): MonitorRow[] => {
    const shape = describeStatement(st.query);
    const label = labelFor(shape);
    if (isMonitorSelfStatement(shape, label)) return [];
    const avgRows = st.calls > 0 ? st.rows / st.calls : 0;
    const expected = expectedFor(label);
    const rowBytes = rowBytesFor(shape, label);
    return [{
      queryid: st.queryid,
      label,
      expected: expected && avgRows <= expected.maxAvgRows ? expected.note : null,
      calls: st.calls,
      rows: st.rows,
      avgRows,
      totalExecMs: st.totalExecMs,
      text: redactLiterals(shape.tail),
      rowBytes,
      estBytes: st.rows * rowBytes,
      wide: wideColumnsFor(shape),
      flags: redFlagsFor(shape, label, avgRows, threshold),
      variants: st.variants ?? 1,
      scope: scopeFor(label),
    }];
  });
  // Ties keep the SQL order (stable sort), then the other measure breaks them.
  const rows = [...all]
    .sort((a, b) => (sort === "bytes" ? b.estBytes - a.estBytes || b.rows - a.rows : b.rows - a.rows || b.estBytes - a.estBytes))
    .slice(0, TOP_STATEMENT_LIMIT);
  const sinceResetMs = raw.statsReset ? Math.max(0, now.getTime() - raw.statsReset.getTime()) : null;
  return {
    topByExec: [...all].sort((a, b) => b.totalExecMs - a.totalExecMs).slice(0, TOP_BY_EXEC),
    execAll: raw.execAll ?? null,
    scopes: buildScopeBreakdown(all, raw, sinceResetMs),
    statsReset: raw.statsReset,
    sinceResetMs,
    windowEnd: now,
    sort,
    dealloc: raw.dealloc,
    totalRows: raw.totalRows,
    statementCount: raw.statementCount,
    estBytesTop: rows.reduce((sum, r) => sum + r.estBytes, 0),
    threshold,
    rows,
    flaggedCount: rows.filter((r) => r.flags.length > 0).length,
  };
}

// ?threshold= from the page's GET form: a positive whole number, else the default.
export function parseRowThreshold(param: string | string[] | undefined): number {
  const v = Number(Array.isArray(param) ? param[0] : param);
  return Number.isInteger(v) && v > 0 ? v : DEFAULT_ROW_THRESHOLD;
}

// ---------------------------------------------------------------------------
// Formatting (page + report)
// ---------------------------------------------------------------------------

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

export function formatAvg(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 1 : 0 });
}

export function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb.toLocaleString("en-US", { maximumFractionDigits: mb < 10 ? 2 : 1 }) + " MB";
}

export function formatDuration(ms: number): string {
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

function formatUtc(d: Date): string {
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

// "Copy for Claude": plain text to paste into a chat or a Claude Code prompt.
// Statement text only - pg_stat_statements has no app user ids and no
// parameter values, and redactLiterals masks anything that looks like one.
export const SORT_LABEL: Record<MonitorSort, string> = { bytes: "estimated bytes", rows: "rows" };
export const TOP_BY_BYTES = 10;

// The rows' share of the estimate, for the top-by-bytes summary.
export function topByBytes(view: MonitorView, n = TOP_BY_BYTES): MonitorRow[] {
  return [...view.rows].sort((a, b) => b.estBytes - a.estBytes).slice(0, n);
}

// formatBytes with GB above 1 GiB - the 10k-user projection only (DB Health keeps MB headers).
export function formatLargeBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toLocaleString("en-US", { maximumFractionDigits: 1 }) + " GB";
  return formatBytes(bytes);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return formatMb(bytes);
  if (bytes >= 1024) return (bytes / 1024).toLocaleString("en-US", { maximumFractionDigits: 1 }) + " KB";
  return `${formatNumber(bytes)} B`;
}

export function formatPct(share: number): string {
  return (share * 100).toLocaleString("en-US", { maximumFractionDigits: share < 0.1 ? 1 : 0 }) + "%";
}

export const SCOPE_LABEL: Record<StatementScope, string> = { fixed: "FIXED", "per-user": "PER-USER", unclassifiable: "UNCLASSIFIABLE" };

// Item I in plain text: the classes, the per-user figure and its source, and the 10k-user projection. The page shows
// the same lines.
export function formatScopeReport(s: ScopeBreakdown): string[] {
  const line = (name: string, t: ScopeTotals) =>
    `${name}: ${formatNumber(t.statements)} statements, ${formatNumber(t.rows)} rows, est ~${formatBytes(t.estBytes)}${s.days ? ` (~${formatBytes(t.estBytes / s.days)}/day)` : ""}`;
  const out = [
    `By class (FIXED = does not grow with users; PER-USER = grows with users; ESTIMATE, the candidate pool${s.rowCoverage !== null ? ` = ${formatPct(s.rowCoverage)} of all public-table rows` : ""}):`,
    line("FIXED", s.fixed),
    line("PER-USER", s.perUser),
    line("UNCLASSIFIABLE (unlabeled or one-off)", s.unclassifiable),
  ];
  if (s.perUserPerActiveUserPerDay !== null && s.fixedPerDay !== null && s.projectedPerDay !== null && s.projectedPerMonth !== null) {
    out.push(
      `PER-USER per active user: ~${formatBytes(s.perUserPerActiveUserPerDay)}/day (${formatNumber(s.activeUsers ?? 0)} active users = distinct users with a live_snapshots row since the reset's Eastern day)`,
      `Projection at ${formatNumber(PROJECTION_USERS)} active users: FIXED ~${formatBytes(s.fixedPerDay)}/day + PER-USER ~${formatBytes(s.perUserPerActiveUserPerDay)} x ${formatNumber(PROJECTION_USERS)} = ~${formatLargeBytes(s.projectedPerDay)}/day, ~${formatLargeBytes(s.projectedPerMonth)}/month (straight line; unclassifiable and rows outside the pool not included)`
    );
  } else {
    out.push("Projection: unavailable (stats reset time or active-user count unknown).");
  }
  return out;
}

// "Copy for Claude": plain text to paste into a chat or a Claude Code prompt.
// Statement text only - pg_stat_statements has no app user ids and no
// parameter values, and redactLiterals masks anything that looks like one.
// queryid is pg_stat_statements' own statement hash, not a user or row id.
export function formatClaudeReport(view: MonitorView, opts: { deployedSha?: string | null } = {}): string {
  const lines: string[] = [];
  lines.push(`DB Monitor report - pg_stat_statements, statements touching public tables, top ${view.rows.length} by ${SORT_LABEL[view.sort]}`);
  lines.push(
    view.statsReset && view.sinceResetMs !== null
      ? `Since last stats reset: ${formatDuration(view.sinceResetMs)} (reset ${formatUtc(view.statsReset)})`
      : "Since last stats reset: unknown"
  );
  lines.push(`Window end (counters read): ${view.windowEnd.toISOString().slice(0, 19).replace("T", " ")} UTC`);
  lines.push(`Deployed commit: ${opts.deployedSha || "unknown (VERCEL_GIT_COMMIT_SHA not set)"}`);
  lines.push(`Total rows, all statements in this database: ${formatNumber(view.totalRows)} (${formatNumber(view.statementCount)} statements)`);
  lines.push(`Estimated rows x measured row width, top ${view.rows.length}: ~${formatMb(view.estBytesTop)} (ESTIMATE)`);
  if (view.dealloc > 0) lines.push(`Note: ${formatNumber(view.dealloc)} statement entries were evicted since the reset, so totals undercount.`);
  lines.push(`Row threshold: ${formatNumber(view.threshold)} avg rows/call. Flagged: ${view.flaggedCount} of ${view.rows.length}.`);
  lines.push('Schema prefix "public". omitted from statement text.');

  const top = topByBytes(view);
  if (top.length) {
    lines.push("");
    lines.push(`Top ${top.length} by estimated bytes:`);
    top.forEach((r, i) => {
      lines.push(
        `${i + 1}. ${r.label ?? "Unlabeled"} - ~${formatBytes(r.estBytes)} (${formatNumber(r.rows)} rows x ${formatBytes(r.rowBytes)}/row)${r.wide.length ? " [WIDE]" : ""}, queryid ${r.queryid}`
      );
    });
  }

  if (view.topByExec.length) {
    lines.push("");
    lines.push(`Top ${view.topByExec.length} by total execution time${view.execAll ? ` (all public-table statements: ${formatNumber(view.execAll)} ms)` : ""}:`);
    view.topByExec.forEach((r, i) => {
      const share = view.execAll ? ` (${formatPct(r.totalExecMs / view.execAll)})` : "";
      lines.push(
        `${i + 1}. ${r.label ?? "Unlabeled"} - ${formatNumber(r.totalExecMs)} ms${share}, ${formatNumber(r.calls)} calls, ${formatAvg(r.calls > 0 ? r.totalExecMs / r.calls : 0)} ms/call, est ~${formatBytes(r.estBytes)}, queryid ${r.queryid}`
      );
    });
  }

  lines.push("");
  lines.push(...formatScopeReport(view.scopes));

  view.rows.forEach((r, i) => {
    lines.push("");
    lines.push(
      `${i + 1}. ${r.flags.length ? "[FLAG] " : ""}${r.label ?? "Unlabeled"}${r.expected ? ` [${r.expected}]` : ""} - queryid ${r.queryid}${r.variants > 1 ? ` (+${r.variants - 1} IN-list variants grouped)` : ""}, ${SCOPE_LABEL[r.scope]}, calls ${formatNumber(r.calls)}, rows ${formatNumber(r.rows)}, avg ${formatAvg(r.avgRows)} rows/call, ~${formatBytes(r.rowBytes)}/row, est ~${formatBytes(r.estBytes)}, exec ${formatNumber(r.totalExecMs)} ms`
    );
    for (const f of r.flags) lines.push(`   [FLAG] ${f.reason}`);
    if (r.wide.length) lines.push(`   [WIDE] Wide column: ${r.wide.join(", ")}`);
    lines.push(`   ${r.text}`);
  });
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Red dot (admin-status.ts): the row threshold, from counters alone
// ---------------------------------------------------------------------------

// The label the daily snapshot stores on a baseline it classified and found no label for.
// The version lets a later labeler re-check exactly those (query-stat-snapshots.ts); a NULL
// label is a baseline from before monitor labels were stored, not yet classified.
export const BASELINE_UNLABELED_MARK = "(unlabeled v1)";
export const isUnlabeledMark = (label: string | null) => label !== null && label.startsWith("(unlabeled");

export type CounterRow = { queryid: string; label: string | null; calls: number; rows: number };

// The red dot's judgement, without statement text: each counter row carries the label the daily
// snapshot stored for it, so expected-heavy reads keep their ceiling. Only the row-threshold flag
// can be judged this way; the text-based flags (retired shapes, unlabeled full-row) show on the
// page. A NULL label (not classified yet) is skipped rather than judged as unlabeled.
export function rowThresholdAlerts(counters: CounterRow[], threshold: number): { queryid: string; label: string | null; reason: string }[] {
  const out: { queryid: string; label: string | null; reason: string; avg: number }[] = [];
  for (const c of counters) {
    if (c.label === null || c.calls <= 0) continue;
    const label = isUnlabeledMark(c.label) ? null : c.label;
    if (label?.startsWith("DB Monitor: self-")) continue;
    const avg = c.rows / c.calls;
    const expected = expectedFor(label);
    const ceiling = expected ? expected.maxAvgRows : threshold;
    if (avg <= ceiling) continue;
    out.push({
      queryid: c.queryid,
      label,
      avg,
      reason: expected
        ? `Averages ${formatNumber(Math.round(avg))} rows/call, above its expected-read ceiling of ${formatNumber(expected.maxAvgRows)}`
        : `Averages ${formatNumber(Math.round(avg))} rows/call (threshold ${formatNumber(threshold)})`,
    });
  }
  return out.sort((a, b) => b.avg - a.avg).map((r) => ({ queryid: r.queryid, label: r.label, reason: r.reason }));
}
