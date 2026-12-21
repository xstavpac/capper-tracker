// DB Monitor (/admin/db-monitor): labels, red flags, FROM-onward text, byte
// estimate, the "Copy for Claude" report, and the admin gate wiring.
//
// The statements are real (db-monitor-fixtures.ts: query-log captures of each
// code path, including the three retired shapes at the commit before #128).
// Each is checked as Prisma sent it AND as pg_stat_statements would store it
// (literal constants swapped for $n).
//
// Pure, no DB. Run with:
//   npx tsx src/lib/db-monitor-acceptance-test.ts
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  STATEMENT_LABELS,
  PICK_COLUMN_COUNT,
  COLUMN_BYTES,
  TABLE_ROW_BYTES,
  DEFAULT_ROW_BYTES,
  DEFAULT_ROW_THRESHOLD,
  DEFAULT_MONITOR_SORT,
  TOP_STATEMENT_LIMIT,
  BASELINE_UNLABELED_MARK,
  describeStatement,
  labelFor,
  redFlagsFor,
  isFullRowPicks,
  rowBytesFor,
  selectedColumns,
  wideColumnsFor,
  columnBytesForSql,
  redactLiterals,
  buildMonitorView,
  formatClaudeReport,
  formatBytes,
  parseMonitorSort,
  parseRowThreshold,
  rowThresholdAlerts,
  formatDuration,
  scopeFor,
  buildScopeBreakdown,
  formatScopeReport,
  formatLargeBytes,
  PROJECTION_USERS,
  type RawSnapshot,
} from "@/lib/db-monitor";
import { STATEMENT_FIXTURES } from "@/lib/db-monitor-fixtures";
import { buildDashboardBundleQuery } from "@/server/data/dashboard-summary";
import { DB_ROW_THRESHOLD_DEFAULT, EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE } from "@/lib/admin-thresholds";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

// What pg_stat_statements does to a statement's text: every literal constant
// (quoted strings, bare numbers outside identifiers and $n) becomes the next $n.
// Its lexer leaves comments alone; this stand-in skips comment lines so an
// apostrophe in one ("doesn't") isn't read as the start of a string.
function asPgStatStatements(sql: string): string {
  let n = 100;
  return sql
    .split("\n")
    .map((line) => {
      const c = line.indexOf("--");
      const code = c >= 0 ? line.slice(0, c) : line;
      const rest = c >= 0 ? line.slice(c) : "";
      return code.replace(/'(?:[^']|'')*'/g, () => `$${n++}`).replace(/(?<![\w$."])\b\d+(?:\.\d+)?\b(?!["\w])/g, () => `$${n++}`) + rest;
    })
    .join("\n");
}

function flagCodes(sql: string, avgRows = 1, threshold = DEFAULT_ROW_THRESHOLD) {
  const s = describeStatement(sql);
  return redFlagsFor(s, labelFor(s), avgRows, threshold).map((f) => f.code);
}

// ---- 1. Every real statement gets its own label and only the flags expected ----
for (const fx of STATEMENT_FIXTURES) {
  for (const [form, sql] of [
    ["as sent", fx.sql],
    ["as pg_stat_statements stores it", asPgStatStatements(fx.sql)],
  ] as const) {
    const s = describeStatement(sql);
    expect(`${fx.name} (${fx.run}, ${form}): label`, labelFor(s), fx.expectLabel);
    expect(`${fx.name} (${form}): red flags`, flagCodes(sql), fx.expectFlags);
    const matching = STATEMENT_LABELS.filter((l) => l.matches(s)).map((l) => l.label);
    expect(`${fx.name} (${form}): matches exactly ${fx.expectLabel ? "one fingerprint" : "no fingerprint"}`, matching, fx.expectLabel ? [fx.expectLabel] : []);
  }
}

// Every label the monitor knows is exercised by at least one real statement.
expect(
  "every fingerprint has a real statement behind it",
  STATEMENT_LABELS.map((l) => l.label).filter((l) => !STATEMENT_FIXTURES.some((f) => f.expectLabel === l)),
  []
);
expect(
  "the labels: the eight from #279, one per statement in the 2026-10-19 prod top 30, the egress-plan reads (2026-10-20), Load older picks and the seven from the 2026-12-01 audit",
  STATEMENT_LABELS.map((l) => l.label).sort(),
  [
    "/picks",
    "/picks final scores",
    "/picks older",
    "Board window",
    "Capper all-time W-L",
    "Capper comparison",
    "Capper include",
    "Capper merge (pick read)",
    "Capper names (import / find-or-create)",
    "Capper names (targeted, pick write)",
    "Capper roster",
    "Cappers with pick counts",
    "Category panel",
    "Category panel (chip-set ANY)",
    "DB Monitor: self-read (baselines)",
    "DB Monitor: self-read (pg_stat_statements)",
    "DB Monitor: self-write (baseline update)",
    "Day consensus",
    "Decay-delta persisted ids",
    "Final-score state",
    "Final-score write (new/changed)",
    "Fuzzy gate: last OK run",
    "Fuzzy gate: new finals",
    "Fuzzy grading",
    "Fuzzy regrade legs",
    "Game observations (model)",
    "Game results by externalId",
    "Game results linescore by id",
    "Game results window",
    "Grade-failure clear (graded pick)",
    "Grade-failure reset (new/changed game data)",
    "Grade-failure write",
    "Grading pending (finals-first)",
    "Grading pending (sweep)",
    "Grading pending (page)",
    "Grading pending legs",
    "Grading sport lookup",
    "Grading status write",
    "Heavy Consensus history (manual all-history backfill)",
    "Heavy Consensus history (nightly / backfill)",
    "Heavy Consensus rate (per user)",
    "Heavy Consensus stored ids",
    "Heavy Consensus upsert",
    "Migrate deploy (build-time)",
    "NFL roster names (bulk import)",
    "NFL situational rates read",
    "NFL team stat upsert",
    "Odds API usage count",
    "Odds event summaries (prop seeds)",
    "Odds events batch read",
    "Odds events fallback read",
    "Odds for tendencies",
    "Odds prop merge (write)",
    "Odds seed check (refresh-odds, batched)",
    "Odds snapshot createdAt check (fresh-odds, batched)",
    "Odds snapshot full row",
    "Pick uniqueKey backfill (cursor read)",
    "Pick uniqueKey write",
    "Platform rates read",
    "Platform rates recompute",
    "Recent swings (stored lines)",
    "Record bundle",
    "Roster cache (grading / import recovery)",
    "Roster refresh diff",
    "Session user",
    "Situational snapshot upsert",
    "Slip id IN",
    "Sport lookup (board)",
    "Sports / leagues reference read",
    "Team record snapshot",
    "Tendencies by sport",
    "Tendency game results",
    "Tendency history (batch)",
    "Tendency history (model)",
    "Tendency snapshot upsert",
    "Tendency upsert",
    "Zone model game results (removed feature)",
    // The seventeen from prod's "(unlabeled v1)" baselines, 2026-12-07.
    "Market Pulse rows",
    "Pulse chart snapshots",
    "Capper name decisions",
    "Final-score team pairs",
    "+EV claim (T-20)",
    "+EV claim (T-2)",
    "+EV write-back",
    "Feed health upsert",
    "Team profiles season finals",
    "My Parlays tickets",
    "My Parlays legs",
    "Sent-leg grading (due legs)",
    "Odds API usage log insert",
    "Import duplicate check",
    "Feature flag overrides",
    "Active recipients (import fan-out)",
    "Prop line exact read",
    "Swap market lines (fresh listing)",
    // The 2026-12-08 DB CPU investigation: the three page bundles and the three odds_snapshots summaries.
    "Dashboard summary bundle",
    "Dashboard capper panels",
    "/cappers page bundle",
    "Ticker odds (game list projection)",
    "Odds game stubs (id + start)",
    "Board odds projection (/live, game page, import list)",
    // The 2026-12-14 DB CPU investigation: the two live-snapshots statements and the Free-plan pick count.
    "Pick count (plan limit)",
    "Live snapshots gate (readGate)",
    "Live snapshots write (writeSnapshots)",
  ].sort()
);
// The statement the dashboard sends TODAY, built by the real code: the fixture above is the shape prod ran before
// 2026-12-14, so this keeps the current shape labelled too. From 2026-12-21 its totals, tiles and weekly cards read the
// daily scoreboard (capper_day_records) instead of the one `scan` of every pick that fed them from 2026-12-14.
{
  const sent = buildDashboardBundleQuery("someone", new Date("2026-12-14T21:00:00Z")).text;
  const matching = STATEMENT_LABELS.filter((l) => l.matches(describeStatement(sent))).map((l) => l.label);
  expect("the dashboard bundle as built now: labelled, one fingerprint", [labelFor(describeStatement(sent)), matching], ["Dashboard summary bundle", ["Dashboard summary bundle"]]);
  const stored = asPgStatStatements(sent);
  expect("... and as pg_stat_statements stores it", labelFor(describeStatement(stored)), "Dashboard summary bundle");
  expect("... the current shape reads its totals from the scoreboard (no `scan` of every pick)", [/\bscan AS \(/.test(sent), /\), totals AS \(\s*SELECT u\.cid AS "capperId"[\s\S]*?FROM capper_day_records c/.test(sent)], [false, true]);
}
expect("label names are unique",new Set(STATEMENT_LABELS.map((l) => l.label)).size, STATEMENT_LABELS.length);
expect("every label names its code path", STATEMENT_LABELS.filter((l) => !l.source.trim()).map((l) => l.label), []);

const fixture = (name: string) => {
  const f = STATEMENT_FIXTURES.find((x) => x.name.startsWith(name));
  if (!f) throw new Error("no fixture " + name);
  return f.sql;
};

// "/picks older" takes the 18-column reload by id + userId, not updatePickStatus's full-row
// findFirst on the same WHERE (its column list, from the full-row "/picks date range" capture).
{
  const fullRowById =
    fixture("/picks date range").split(" FROM ")[0] +
    ' FROM "public"."picks" WHERE ("public"."picks"."id" = $1 AND "public"."picks"."userId" = $2) LIMIT $3 OFFSET $4';
  expect("a full-row pick by id + userId is not /picks older", labelFor(describeStatement(fullRowById)), null);
}

// ---- 2. Shape details the flags rest on ----
{
  const a = describeStatement(fixture("retired A"));
  const b = describeStatement(fixture("retired B"));
  const c = describeStatement(fixture("retired C"));
  expect("retired shapes are full-row reads of the 29-column schema of their day", [a, b, c].map((s) => s.picksColumnsSelected), [29, 29, 29]);
  expect("full row = within 3 of today's column count", [PICK_COLUMN_COUNT >= 29, [a, b, c].every(isFullRowPicks)], [true, true]);
  expect("today's full-row board read counts as full row", isFullRowPicks(describeStatement(fixture("board window, main"))), true);
  expect("#277's projected board read (18 columns) does not", [describeStatement(fixture("board window, #277")).picksColumnsSelected, isFullRowPicks(describeStatement(fixture("board window, #277")))], [18, false]);
  expect("capper comparison's 15-column read does not", isFullRowPicks(describeStatement(fixture("capper comparison"))), false);
  expect("retired C's WHERE is userId alone", c.where, '"picks"."userId" = $1');

  // Capper comparison has everything the loose description of C has (userId,
  // ORDER BY gameTime, no bound, no LIMIT) - the capperId predicate keeps it out.
  const cmp = describeStatement(fixture("capper comparison"));
  expect("capper comparison: userId, ORDER BY gameTime, no bound, no LIMIT", [/"userId" = /.test(cmp.where), /ORDER BY "picks"\."gameTime"/.test(cmp.text), cmp.hasGameTimeBound, cmp.hasLimit], [true, true, false, false]);
  expect("... and still not retired shape C", flagCodes(fixture("capper comparison")).includes("RETIRED_C"), false);

  // Each retired shape stops matching once it gets a date bound or (for C) a LIMIT.
  const bounded = (sql: string) => sql.replace(/\) OFFSET \$(\d+)$/, ` AND "public"."picks"."gameTime" >= $99) OFFSET $$$1`);
  expect("A with a gameTime bound is not A", flagCodes(bounded(fixture("retired A"))).includes("RETIRED_A"), false);
  expect("B with a gameTime bound is not B", flagCodes(fixture("retired B").replace('("j1"."id" IS NOT NULL)', '("j1"."id" IS NOT NULL) AND "public"."picks"."gameTime" >= $9')).includes("RETIRED_B"), false);
  expect("C with a LIMIT is not C", flagCodes(fixture("retired C").replace(/OFFSET \$2$/, "LIMIT $2 OFFSET $3")).includes("RETIRED_C"), false);
  expect("C with a gameTime bound is not C", flagCodes(fixture("retired C").replace('WHERE "public"."picks"."userId" = $1', 'WHERE ("public"."picks"."userId" = $1 AND "public"."picks"."gameTime" >= $3)')).includes("RETIRED_C"), false);
}

// ---- 3. FROM-onward text ----
{
  const full = describeStatement(fixture("/picks date range"));
  expect("a plain SELECT is shown from its FROM", full.tail.startsWith('FROM "picks" WHERE ("picks"."userId" = $1'), true);
  expect("... with no SELECT list left in it", /"picks"\."homeTeam",/.test(full.tail), false);
  expect("... and ORDER BY / OFFSET kept", full.tail.endsWith('ORDER BY "picks"."gameTime" DESC OFFSET $4'), true);
  const nested = describeStatement('SELECT extract(epoch FROM p."createdAt") AS e, (SELECT 1 FROM sports) AS x FROM picks p WHERE p."userId" = $1 LIMIT $2');
  expect("a FROM inside parentheses is not the statement's FROM", nested.tail, 'FROM picks p WHERE p."userId" = $1 LIMIT $2');
  expect("... and LIMIT is found at the top level", [nested.hasLimit, nested.primaryTable], [true, "picks"]);
  const sub = describeStatement(fixture("grading pending count()"));
  expect("count() subquery: FROM (subquery) shown whole from FROM", sub.tail.startsWith('FROM (SELECT "picks"."id" FROM "picks" WHERE'), true);
  const cte = describeStatement(fixture("record bundle"));
  expect("a WITH statement is shown whole", cte.tail.startsWith("WITH base AS MATERIALIZED ( SELECT"), true);
  expect("SQL comments are dropped before the text goes on one line", [/--/.test(cte.text), /AND p\."capperId" = ANY\(\$2::text\[\]\)/.test(cte.text)], [false, true]);
  expect('the "public". prefix is dropped', /"public"\./.test(describeStatement(fixture("retired B")).tail), false);
}

// ---- 4. Row threshold, parsing ----
{
  const sql = fixture("capper comparison");
  expect("avg exactly at the threshold is not flagged", flagCodes(sql, 500, 500), []);
  expect("avg over the threshold is flagged", flagCodes(sql, 500.5, 500), ["ROW_THRESHOLD"]);
  expect("threshold is configurable", flagCodes(sql, 120, 100), ["ROW_THRESHOLD"]);
  expect("the default threshold comes from admin-thresholds.ts", DEFAULT_ROW_THRESHOLD, DB_ROW_THRESHOLD_DEFAULT);
  expect("parseRowThreshold",[parseRowThreshold(undefined), parseRowThreshold("250"), parseRowThreshold(["40", "9"]), parseRowThreshold("0"), parseRowThreshold("-5"), parseRowThreshold("1.5"), parseRowThreshold("abc")], [500, 250, 40, 500, 500, 500, 500]);
}

// ---- 4b. Expected-heavy cron reads (rows 1, 5, 8 of the 2026-10-19 prod top 30, and the roster refresh) ----
{
  expect(
    "exactly the five daily cron reads (four full-history, plus Heavy Consensus's nightly window) are expected-heavy at the configured ceiling, and the manual backfill is expected-heavy with no ceiling",
    STATEMENT_LABELS.filter((l) => l.expected).map((l) => [l.label, l.expected!.maxAvgRows, l.expected!.note]),
    [
      ["Odds for tendencies", EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE],
      ["Game observations (model)", EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE],
      ["Decay-delta persisted ids", EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE],
      ["Roster refresh diff", EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE],
      ["Heavy Consensus history (nightly / backfill)", EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE],
      ["Heavy Consensus history (manual all-history backfill)", Infinity, "expected (manual script, all history)"],
    ]
  );
  expect("ceiling 5,000, note as agreed", [EXPECTED_HEAVY_MAX_AVG_ROWS, EXPECTED_HEAVY_NOTE], [5000, "expected (daily cron, full history)"]);
  // Prod's averages that day: 1,647 / 1,514 / 1,250 rows per call.
  for (const [name, avg] of [["odds for tendencies", 1647], ["game observations", 1514], ["decay-delta persisted ids", 1250]] as const) {
    const sql = fixture(name);
    expect(`${name}: ${avg} avg rows is not flagged`, flagCodes(sql, avg), []);
    expect(`${name}: at the ceiling is not flagged`, flagCodes(sql, 5000), []);
    expect(`${name}: over the ceiling is flagged`, flagCodes(sql, 5000.5), ["ROW_THRESHOLD"]);
    expect(`${name}: ... and a lower ?threshold= doesn't apply to it`, flagCodes(asPgStatStatements(sql), 1000, 100), []);
  }
  // Heavy Consensus history: the bounded window keeps the 5,000 ceiling; the no-lower-bound
  // backfill script has none (its rows are the whole qualifying history, 24k and growing).
  {
    const nightly = fixture("Heavy Consensus history, nightly window");
    const backfill = fixture("Heavy Consensus history, all history");
    expect("HC nightly: 1,691 avg (prod) is not flagged, at the ceiling is not, over it is", [flagCodes(nightly, 1691), flagCodes(nightly, 5000), flagCodes(nightly, 5000.5)], [[], [], ["ROW_THRESHOLD"]]);
    expect("HC backfill: 11,016 avg (prod) and a full 24,269-row history are not flagged", [flagCodes(backfill, 11016), flagCodes(backfill, 24269), flagCodes(asPgStatStatements(backfill), 1e9, 100)], [[], [], []]);
    expect("HC: the two shapes are told apart by the lower bound only", [labelFor(describeStatement(nightly)), labelFor(describeStatement(backfill))], ["Heavy Consensus history (nightly / backfill)", "Heavy Consensus history (manual all-history backfill)"]);
    const view = buildMonitorView(
      { statsReset: null, dealloc: 0, totalRows: 0, statementCount: 1, top: [{ queryid: "b", query: asPgStatStatements(backfill), calls: 3, rows: 33048, totalExecMs: 1 }] },
      500,
      new Date()
    );
    expect("view: the backfill row carries its note and no flag", [view.rows[0].expected, view.rows[0].flags.length, view.flaggedCount], ["expected (manual script, all history)", 0, 0]);
  }
  expect("an ordinary label still uses the threshold", flagCodes(fixture("tendency game results"), 501), ["ROW_THRESHOLD"]);

  const view = buildMonitorView(
    {
      statsReset: null,
      dealloc: 0,
      totalRows: 0,
      statementCount: 3,
      top: [
        { queryid: "1", query: asPgStatStatements(fixture("odds for tendencies")), calls: 6, rows: 9881, totalExecMs: 1950 },
        { queryid: "2", query: fixture("game observations"), calls: 1, rows: 6000, totalExecMs: 9 },
        { queryid: "3", query: fixture("tendency game results"), calls: 6, rows: 2529, totalExecMs: 160 },
      ],
    },
    500,
    new Date()
  );
  expect("view: under the ceiling -> note, no flag; over -> flag, no note", view.rows.map((r) => [r.expected, r.flags.map((f) => f.code)]), [
    [EXPECTED_HEAVY_NOTE, []],
    [null, ["ROW_THRESHOLD"]],
    [null, []],
  ]);
  expect("view: only the over-ceiling row counts as flagged", view.flaggedCount, 1);
  const lines = formatClaudeReport(view).split("\n");
  expect(
    "report: the expected note follows the label",
    lines.some((l) => l.startsWith("1. Odds for tendencies [expected (daily cron, full history)] - queryid 1, FIXED, calls 6, rows 9,881, avg 1,647 rows/call, ")),
    true
  );
  expect("report: over-ceiling reason", lines.includes("   [FLAG] Averages 6,000 rows/call, above its expected-read ceiling of 5,000"), true);

  // The monitor's own reads and writes never show, and never flag, even far over the threshold.
  const self = buildMonitorView(
    {
      statsReset: null,
      dealloc: 0,
      totalRows: 0,
      statementCount: 5,
      top: [
        { queryid: "s1", query: asPgStatStatements(fixture("DB Monitor self-read of pg_stat_statements")), calls: 30, rows: 90000, totalExecMs: 50 },
        { queryid: "s2", query: fixture("DB Monitor self-write, baseline upsert"), calls: 30, rows: 30000, totalExecMs: 50 },
        { queryid: "s3", query: fixture("DB Monitor self-read of the baselines"), calls: 30, rows: 30000, totalExecMs: 50 },
        { queryid: "s4", query: 'INSERT INTO query_stat_daily (id, date, label, calls, rows, "avgRows", "statsReset") VALUES ($1, $2, $3, $4, $5, $6, $7)', calls: 30, rows: 30, totalExecMs: 5 },
        { queryid: "3", query: fixture("tendency game results"), calls: 6, rows: 2529, totalExecMs: 160 },
      ],
    },
    500,
    new Date()
  );
  expect("view: the monitor's own statements are left out; app rows stay", self.rows.map((r) => r.queryid), ["3"]);
  expect("view: and raise no flag", self.flaggedCount, 0);
  expect("report: none of them in the text", /pg_stat_statements s LEFT JOIN|query_stat_(?:baselines|daily)/.test(formatClaudeReport(self)), false);
}

// ---- 5. Byte estimate (measured prod widths, 2026-12-01) ----
{
  const bytes = (sql: string) => {
    const s = describeStatement(asPgStatStatements(sql));
    return rowBytesFor(s, labelFor(s));
  };
  // The audit's figures: game results window ~202 B, capper id + name ~45 B, odds snapshot row ~287 KB.
  // Production's window read (queryid 245129514934154289) also selects linescoreJson (~74 B):
  // ~194 B a row, the audit's ~202 B. The shared-pool capture without it is ~120 B.
  const prodWindowCols = ["id", "createdAt", "gameDate", "homeTeam", "awayTeam", "externalId", "homeScore", "awayScore", "firstFiveHomeScore", "firstFiveAwayScore", "firstInningHomeScore", "firstInningAwayScore", "linescoreJson", "gameNumber"];
  const prodWindow = `SELECT ${prodWindowCols.map((c) => `"public"."game_results"."${c}"`).join(", ")} FROM "public"."game_results" WHERE ("public"."game_results"."sportKey" = $1 AND "public"."game_results"."gameDate" >= $2 AND "public"."game_results"."gameDate" <= $3) OFFSET $4`;
  expect("game results window (prod shape): ~194 B, labelled, wide via linescoreJson", [bytes(prodWindow), labelFor(describeStatement(prodWindow)), wideColumnsFor(describeStatement(prodWindow))], [194, "Game results window", ["game_results.linescoreJson"]]);
  expect("game results window (shared-pool capture, no linescore): ~120 B", bytes(fixture("game results pool, one")), 120);
  expect("capper names (id + name): ~41 B", bytes(fixture("capper names scan")), 41);
  expect("odds snapshot full row: ~281 KB (data is 281,059 B on average)", bytes(fixture("odds snapshot full row")), 281134);
  expect("... the same as the table's whole row", TABLE_ROW_BYTES.odds_snapshots, 281134);
  expect("a full-row picks read is the sum of its columns", bytes(fixture("retired C")) === 318 && bytes(fixture("retired C")) < TABLE_ROW_BYTES.picks, true);
  expect("the 18-column board read is narrower than the full row", bytes(fixture("board window, #277")) < bytes(fixture("board window, main")), true);
  expect("raw SQL resolves aliases (c.id, c.name)", selectedColumns(describeStatement("SELECT c.id, c.name, COALESCE(p.n, 0)::int AS \"pickCount\" FROM cappers c LEFT JOIN x p ON p.cid = c.id")), [
    { table: "cappers", column: "id" },
    { table: "cappers", column: "name" },
  ]);
  expect("a label's own rowBytes wins (category panel, CTE output)", bytes(fixture("category panel, chip-set ANY")), 92);
  expect("writes without RETURNING send nothing back", [bytes(fixture("uniqueKey UPDATE")), bytes(fixture("grading status UPDATE"))], [0, 0]);
  expect("Prisma count(): one number", bytes(fixture("odds_api_usage_log count")), 8);
  expect("SELECT * of a measured table: its whole row", rowBytesFor(describeStatement('SELECT * FROM "public"."users" WHERE "id" = $1'), null), TABLE_ROW_BYTES.users);
  expect("an unmeasured table falls back to DEFAULT_ROW_BYTES", rowBytesFor(describeStatement('SELECT "x"."a" FROM "public"."odds_alt_line_fetches" WHERE 1 = 1'), null), DEFAULT_ROW_BYTES);
  expect("a WITH statement with no label width falls back too", bytes(fixture("record bundle")), DEFAULT_ROW_BYTES);
  // 2026-12-08: the three odds_snapshots summaries reference s.data, so before their labels each counted as a whole
  // ~281 KB board. Each now carries its measured prod width.
  expect(
    "odds summaries: measured widths, not the whole board (ticker, stubs, board projection)",
    [bytes(fixture("ticker odds")), bytes(fixture("odds game stubs")), bytes(fixture("board odds projection"))],
    [3146, 1750, 18616]
  );
  expect("page bundles carry no width: DEFAULT_ROW_BYTES per call", [bytes(fixture("/dashboard summary bundle")), bytes(fixture("dashboard capper panels")), bytes(fixture("/cappers page bundle"))], [DEFAULT_ROW_BYTES, DEFAULT_ROW_BYTES, DEFAULT_ROW_BYTES]);
  expect("formatDuration", [formatDuration(42 * 60000), formatDuration((5 * 60 + 7) * 60000), formatDuration((3 * 24 + 4) * 3600000)], ["42m", "5h 7m", "3d 4h"]);
  expect("formatBytes", [formatBytes(41), formatBytes(2048), formatBytes(281134 * 3262)], ["41 B", "2 KB", "874.6 MB"]);
  // The SQL-side ranking uses the same widths, keyed table.column.
  const sqlWidths = columnBytesForSql();
  expect("columnBytesForSql: every measured column, keyed table.column", [sqlWidths["odds_snapshots.data"], sqlWidths["cappers.name"], Object.keys(sqlWidths).length], [281059.4, 10.4, Object.values(COLUMN_BYTES).reduce((n, c) => n + Object.keys(c).length, 0)]);
}

// ---- 5b. Wide columns ----
{
  const wide = (sql: string) => wideColumnsFor(describeStatement(asPgStatStatements(sql)));
  expect("odds snapshot full row selects odds_snapshots.data", wide(fixture("odds snapshot full row")), ["odds_snapshots.data"]);
  expect("the linescore read selects game_results.linescoreJson", wide(fixture("game results linescore by id")), ["game_results.linescoreJson"]);
  expect("NFL situational rates read selects the quarter / scoring-play JSON", wide(fixture("NFL situational rates read")).sort(), ["game_results.quartersJson", "game_results.scoringPlaysJson"]);
  expect("the generator trace's detail column", wideColumnsFor(describeStatement('SELECT "public"."parlay_generator_runs"."id", "public"."parlay_generator_runs"."detail" FROM "public"."parlay_generator_runs" WHERE "public"."parlay_generator_runs"."id" = $1')), ["parlay_generator_runs.detail"]);
  expect("SELECT * of odds_snapshots", wideColumnsFor(describeStatement("SELECT * FROM odds_snapshots WHERE id = $1")), ["odds_snapshots.data"]);
  expect("reading data inside SQL (jsonb laterals) is not sending it", [wide(fixture("odds for tendencies")), wide(fixture("recent swings, stored lines"))], [[], []]);
  expect("a narrow game_results read is not wide", wide(fixture("game results pool, one")), []);
  const view = buildMonitorView(
    { statsReset: null, dealloc: 0, totalRows: 0, statementCount: 1, top: [{ queryid: "w", query: fixture("odds snapshot full row"), calls: 3464, rows: 3262, totalExecMs: 1 }] },
    500,
    new Date()
  );
  expect("view: wide is a marker, not a red flag (no dot for a by-design wide read)", [view.rows[0].wide, view.rows[0].flags, view.flaggedCount], [["odds_snapshots.data"], [], 0]);
  expect("report: [WIDE] line", formatClaudeReport(view).includes("   [WIDE] Wide column: odds_snapshots.data"), true);
}

// ---- 5c. Ranking: estimated bytes by default, rows on request ----
{
  // The audit's case: the odds snapshot read returns few rows (3,262) but ~0.9 GB; ranked by
  // rows it sat below thousands of cheap capper-name rows and never showed.
  const raw: RawSnapshot = {
    statsReset: null,
    dealloc: 0,
    totalRows: 0,
    statementCount: 3,
    top: [
      { queryid: "cap", query: fixture("capper names scan"), calls: 6886, rows: 1394034, totalExecMs: 1 },
      { queryid: "win", query: fixture("game results pool, one"), calls: 9444, rows: 760446, totalExecMs: 1 },
      { queryid: "odds", query: fixture("odds snapshot full row"), calls: 3464, rows: 3262, totalExecMs: 1 },
    ],
  };
  const byBytes = buildMonitorView(raw, 500, new Date());
  expect("default sort is bytes", [DEFAULT_MONITOR_SORT, byBytes.sort], ["bytes", "bytes"]);
  expect("by bytes: the odds snapshot read ranks first", byBytes.rows.map((r) => r.queryid), ["odds", "win", "cap"]);
  expect("by rows: the old order", buildMonitorView(raw, 500, new Date(), "rows").rows.map((r) => r.queryid), ["cap", "win", "odds"]);
  expect("parseMonitorSort", [parseMonitorSort(undefined), parseMonitorSort("rows"), parseMonitorSort(["rows"]), parseMonitorSort("bytes"), parseMonitorSort("x")], ["bytes", "rows", "rows", "bytes", "bytes"]);
  const pool: RawSnapshot = { ...raw, top: Array.from({ length: 45 }, (_, i) => ({ queryid: String(i), query: fixture("capper names scan"), calls: 1, rows: 1000 - i, totalExecMs: 1 })) };
  expect("the SQL candidate pool is cut to the top list", buildMonitorView(pool, 500, new Date()).rows.length, TOP_STATEMENT_LIMIT);
  expect("est bytes = rows x row width", byBytes.rows.find((r) => r.queryid === "odds")?.estBytes, 3262 * 281134);
}

// ---- 5d. Red dot from counters alone (rowThresholdAlerts) ----
{
  const c = (queryid: string, label: string | null, calls: number, rows: number) => ({ queryid, label, calls, rows });
  const alerts = rowThresholdAlerts(
    [
      c("a", "Odds for tendencies", 6, 9881), // expected-heavy, under its 5,000 ceiling
      c("b", "Roster cache (grading / import recovery)", 237, 184141), // 777 avg, ordinary label
      c("c", BASELINE_UNLABELED_MARK, 2, 1400), // classified, no label: judged as unlabeled
      c("d", null, 1, 99999), // not classified yet: skipped, not a false alarm
      c("e", "Heavy Consensus history (manual all-history backfill)", 1, 1e9), // no ceiling
      c("f", "DB Monitor: self-read (baselines)", 1, 9000), // bookkeeping
      c("g", "Game observations (model)", 1, 6000), // over its ceiling
    ],
    500
  );
  expect("only over-threshold / over-ceiling statements, largest average first", alerts.map((a) => [a.queryid, a.label]), [
    ["g", "Game observations (model)"],
    ["b", "Roster cache (grading / import recovery)"],
    ["c", null],
  ]);
  expect("reasons match the page's", alerts.map((a) => a.reason), [
    "Averages 6,000 rows/call, above its expected-read ceiling of 5,000",
    "Averages 777 rows/call (threshold 500)",
    "Averages 700 rows/call (threshold 500)",
  ]);
  expect("no counters -> nothing", rowThresholdAlerts([], 500), []);
}

// ---- 6. View + "Copy for Claude" report ----
{
  const raw: RawSnapshot = {
    statsReset: new Date("2026-10-19T02:00:00Z"),
    dealloc: 0,
    totalRows: 1234567,
    statementCount: 812,
    top: [
      { queryid: "1", query: fixture("retired A"), calls: 40, rows: 120000, totalExecMs: 5321.4 },
      { queryid: "2", query: fixture("board window, #277"), calls: 900, rows: 27000, totalExecMs: 812.2 },
      { queryid: "3", query: fixture("capper comparison"), calls: 3, rows: 2400, totalExecMs: 90 },
    ],
  };
  const view = buildMonitorView(raw, 500, new Date("2026-10-19T05:30:00Z"), "rows");
  expect("view: avg rows, labels, flagged count", [view.rows.map((r) => r.avgRows), view.rows.map((r) => r.label), view.flaggedCount], [[3000, 30, 800], [null, "Board window", "Capper comparison"], 2]);
  expect("view: per-row widths from the selected columns", view.rows.map((r) => r.rowBytes), [318, 189, 167]);
  expect("view: estimate = sum(rows x width)", view.estBytesTop, 120000 * 318 + 27000 * 189 + 2400 * 167);
  expect("view: time since reset, window end", [formatDuration(view.sinceResetMs ?? -1), view.windowEnd.toISOString()], ["3h 30m", "2026-10-19T05:30:00.000Z"]);

  const report = formatClaudeReport(view, { deployedSha: "566703b3d4c" });
  const lines = report.split("\n");
  expect("report: header lines", lines.slice(0, 5), [
    "DB Monitor report - pg_stat_statements, statements touching public tables, top 3 by rows",
    "Since last stats reset: 3h 30m (reset 2026-10-19 02:00 UTC)",
    "Window end (counters read): 2026-10-19 05:30:00 UTC",
    "Deployed commit: 566703b3d4c",
    "Total rows, all statements in this database: 1,234,567 (812 statements)",
  ]);
  expect("report: MB estimate is labelled an estimate", /^Estimated rows x measured row width, top 3: ~41.6 MB \(ESTIMATE\)$/.test(lines[5]), true);
  expect("report: no SHA -> says so", formatClaudeReport(view).includes("Deployed commit: unknown (VERCEL_GIT_COMMIT_SHA not set)"), true);
  const top = lines.indexOf("Top 3 by estimated bytes:");
  expect("report: top by bytes, largest first, with queryid and per-row width", lines.slice(top + 1, top + 4), [
    "1. Unlabeled - ~36.4 MB (120,000 rows x 318 B/row), queryid 1",
    "2. Board window - ~4.87 MB (27,000 rows x 189 B/row), queryid 2",
    "3. Capper comparison - ~391.4 KB (2,400 rows x 167 B/row), queryid 3",
  ]);
  expect("report: flagged statement line carries queryid and bytes", lines.includes("1. [FLAG] Unlabeled - queryid 1, UNCLASSIFIABLE, calls 40, rows 120,000, avg 3,000 rows/call, ~318 B/row, est ~36.4 MB, exec 5,321 ms"), true);
  expect("report: each flag reason on its own [FLAG] line", lines.filter((l) => l.startsWith("   [FLAG] ")).length, 3 + 1);
  expect("report: unflagged statement has no [FLAG]", lines.includes("2. Board window - queryid 2, PER-USER, calls 900, rows 27,000, avg 30 rows/call, ~189 B/row, est ~4.87 MB, exec 812 ms"), true);
  expect("report: full FROM/WHERE/ORDER text, not the SELECT list", [report.includes('   FROM "picks" WHERE ("picks"."userId" = $1 AND "picks"."sportId" = $2 AND "picks"."gameTime" >= $3 AND "picks"."gameTime" <= $4) ORDER BY "picks"."gameTime" ASC, "picks"."createdAt" ASC, "picks"."id" ASC OFFSET $5'), /SELECT "picks"\."id"/.test(report)], [true, false]);
  const many: RawSnapshot = { ...raw, top: Array.from({ length: 12 }, (_, i) => ({ queryid: "q" + i, query: fixture("capper comparison"), calls: 1, rows: 100 + i, totalExecMs: 1 })) };
  const manyLines = formatClaudeReport(buildMonitorView(many, 500, new Date())).split("\n");
  expect("report: the top-by-bytes list stops at 10", [manyLines.includes("Top 10 by estimated bytes:"), manyLines.filter((l) => /^\d+\. Capper comparison - ~/.test(l)).length], [true, 10]);

  const evicted = formatClaudeReport(buildMonitorView({ ...raw, dealloc: 17 }, 500, new Date()));
  expect("report: evictions are called out", evicted.includes("Note: 17 statement entries were evicted since the reset, so totals undercount."), true);
}

// ---- 7. No user ids or parameter values ----
{
  const leaky = `SELECT "a" FROM "public"."users" WHERE "email" = 'someone@example.com' AND "id" = 'clx9k2m3n4p5q6r7s8t9u0v1' AND "supabaseId" = '3f2b8c1e-9d4a-4b6f-8e2a-1c3d5e7f9a0b' AND "n" = '12345678' AND "status" = 'WIN'`;
  const out = redactLiterals(describeStatement(leaky).tail);
  expect("emails, cuids, uuids and long numbers are masked", (out.match(/'<redacted>'/g) ?? []).length, 4);
  expect("... an enum literal is left alone", out.includes(`"status" = 'WIN'`), true);
  const view = buildMonitorView({ statsReset: null, dealloc: 0, totalRows: 1, statementCount: 1, top: [{ queryid: "9", query: leaky, calls: 1, rows: 1, totalExecMs: 1 }] }, 500, new Date());
  const report = formatClaudeReport(view);
  expect("report carries none of them", [/someone@example\.com|clx9k2m|3f2b8c1e|12345678/.test(report), report.includes("Since last stats reset: unknown")], [false, true]);
  const fixtureText = STATEMENT_FIXTURES.map((f) => f.sql).join("\n");
  expect("fixtures carry no seeded ids or emails", /dbmon-|[\w.+-]+@[\w-]+\.[\w.-]+/.test(fixtureText), false);
}

// ---- 8. Admin gate wiring (source-level) ----
{
  const root = join(__dirname, "..", "..");
  const src = (p: string) => readFileSync(join(root, p), "utf8");
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir)).flatMap((n) => (statSync(join(root, dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

  const gate = src("src/server/admin-gate.ts");
  expect("gate: the direct, uncached flag check on admin_ops_console", [/isFeatureEnabledForUser\(ADMIN_OPS_CONSOLE_FLAG_KEY, user\.id\)/.test(gate), /getNavFeatureFlags|cachedByTag|unstable_cache/.test(gate)], [true, false]);

  const adminFiles = walk("src/app/(app)/admin").filter((f) => /(page|layout)\.tsx$/.test(f));
  expect("admin: layout + index + two tabs", adminFiles.length >= 4, true);
  for (const f of adminFiles) {
    const s = readFileSync(join(root, f), "utf8");
    expect(`${f.replace(/\\/g, "/")}: awaits requireAdminOpsPage, no other flag check`, [/await requireAdminOpsPage\(\)/.test(s), /isFeatureEnabledForUser|IMPORT_SKIPPED_LINES_FLAG_KEY/.test(s)], [true, false]);
  }

  const actions = src("src/server/actions/db-monitor.ts");
  const fns = actions.split(/(?=export async function )/).filter((p) => p.startsWith("export async function "));
  expect("admin actions: there is at least one", fns.length > 0, true);
  expect("admin actions: each one's first statement is await requireAdminOpsAction()", fns.map((f) => f.split("\n")[1]?.trim()), fns.map(() => "await requireAdminOpsAction();"));

  const data = src("src/server/data/db-monitor.ts");
  const load = data.slice(data.indexOf("export async function loadDbMonitorSnapshot"), data.indexOf("export async function resetPgStatStatements"));
  const monitorSql = data.slice(data.indexOf("export function dbMonitorSql"), data.indexOf("export async function loadDbMonitorSnapshot"));
  expect("monitor read: one statement (the dbMonitorSql builder), uncached", [(load.match(/\$queryRaw/g) ?? []).length, /\$queryRaw<Row\[\]>\(dbMonitorSql\(/.test(load), /cachedByTag|unstable_cache/.test(data)], [1, true, false]);
  expect("monitor read: work_mem raised for that transaction only (no temp spill)", /\$transaction\(\[\s*prisma\.\$executeRaw`SET LOCAL work_mem = '32MB'`/.test(load), true);
  expect("monitor read: SQL ranks a candidate pool by the selected order, larger than the list", [/ORDER BY CASE WHEN \$\{sort\}::text = 'rows'/.test(monitorSql), /LIMIT \$\{CANDIDATE_POOL\}/.test(monitorSql)], [true, true]);
  const counters = data.slice(data.indexOf("export async function loadRowThresholdCounters"));
  expect(
    "red-dot read: counters only (pg_stat_statements(false)), no query text, cut at the threshold in SQL",
    [/extensions\.pg_stat_statements\(false\)/.test(counters), /\bs\.query\b/.test(counters), /s\.rows > \$\{threshold\}::float8 \* s\.calls/.test(counters)],
    [true, false, true]
  );
  const page = src("src/app/(app)/admin/db-monitor/page.tsx");
  expect("monitor page: no cache, no polling", /cachedByTag|unstable_cache|setInterval|revalidate =/.test(page), false);

  const migration = src("prisma/migrations/20261019120000_add_admin_ops_console_flag/migration.sql");
  expect("migration: flag seeded OFF, overrides for both admin emails", [/VALUES \('admin_ops_console', false/.test(migration), /'bishopdykes@gmail\.com'/.test(migration), /'xstavpac@gmail\.com'/.test(migration)], [true, true, true]);
}

// ---- F/I/J (2026-12-07): IN-list grouping, FIXED vs PER-USER, top by execution time ----
{
  // F. The SQL's grouping key, applied in JS the way Postgres applies it (same ARE features: \( \$ \d).
  const data = readFileSync(join(process.cwd(), "src/server/data/db-monitor.ts"), "utf8");
  expect(
    "F: the monitor read groups on IN-lists collapsed and $n renumbered",
    data.includes("regexp_replace(regexp_replace(query, 'IN \\\\((\\\\$\\\\d+(, ?)?)+\\\\)', 'IN ($...)', 'g'), '\\\\$\\\\d+', '$n', 'g') AS shape") && /FROM s0 GROUP BY shape/.test(data),
    true
  );
  const shape = (q: string) => q.replace(/IN \((\$\d+(, ?)?)+\)/g, "IN ($...)").replace(/\$\d+/g, "$n");
  const two = 'SELECT a FROM "sent_parlay_legs" WHERE "sentParlayId" IN ($1,$2) ORDER BY "legIndex" ASC OFFSET $3';
  const three = 'SELECT a FROM "sent_parlay_legs" WHERE "sentParlayId" IN ($1,$2,$3) ORDER BY "legIndex" ASC OFFSET $4';
  const spaced = 'SELECT a FROM "sent_parlay_legs" WHERE "sentParlayId" IN ($1, $2, $3, $4) ORDER BY "legIndex" ASC OFFSET $5';
  expect("F: IN-list lengths 2, 3 and 4 (with or without spaces) share one key", new Set([shape(two), shape(three), shape(spaced)]).size, 1);
  expect("F: a different statement keeps its own key", shape(two) === shape(two.replace("ASC", "DESC")), false);
  expect("F: an IN of literal casts (not bare placeholders) is left alone", shape("WHERE s IN (CAST($1::text AS x),CAST($2::text AS x))"), "WHERE s IN (CAST($n::text AS x),CAST($n::text AS x))");
  expect("F: the pool adds the top by execution time", [/UNION\s*\(SELECT \* FROM ranked ORDER BY total_exec_time DESC LIMIT \$\{EXEC_POOL\}\)/.test(data), /'variants', variants/.test(data)], [true, true]);
  expect("F: active users come from live_snapshots since the reset's Eastern day", /count\(DISTINCT "userId"\) FROM live_snapshots\s+WHERE "slateDate" >= coalesce\(\(\(SELECT stats_reset FROM info\) AT TIME ZONE 'America\/New_York'\)::date/.test(data), true);

  // I. Every label is placed. PER-USER is the default, so the list is pinned here: a new label lands on purpose.
  const byScope = (sc: string) => STATEMENT_LABELS.map((l) => l.label).filter((l) => scopeFor(l) === sc).sort();
  expect("I: every label is FIXED, PER-USER or UNCLASSIFIABLE", STATEMENT_LABELS.every((l) => ["fixed", "per-user", "unclassifiable"].includes(scopeFor(l.label))), true);
  expect("I: an unlabeled statement is UNCLASSIFIABLE", scopeFor(null), "unclassifiable");
  expect(
    "I: the PER-USER labels",
    byScope("per-user"),
    [
      "/picks", "/picks final scores", "/picks older", "Board window", "Capper all-time W-L", "Capper comparison", "Capper include", "Capper merge (pick read)",
      "Capper names (import / find-or-create)", "Capper names (targeted, pick write)", "Capper roster", "Cappers with pick counts", "Category panel",
      "Category panel (chip-set ANY)", "Day consensus", "Fuzzy grading", "Fuzzy regrade legs", "Grade-failure clear (graded pick)",
      "Grade-failure reset (new/changed game data)", "Grade-failure write", "Grading pending (finals-first)", "Grading pending (sweep)", "Grading pending (page)", "Grading pending legs",
      "Grading status write", "Heavy Consensus history (nightly / backfill)", "Heavy Consensus rate (per user)", "Odds events batch read",
      "Odds events fallback read", "Record bundle", "Session user", "Slip id IN", "Sport lookup (board)", "Sports / leagues reference read",
      "Market Pulse rows", "Pulse chart snapshots", "Capper name decisions", "+EV claim (T-20)", "+EV claim (T-2)", "+EV write-back", "My Parlays tickets",
      "My Parlays legs", "Sent-leg grading (due legs)", "Import duplicate check", "Active recipients (import fan-out)",
      "Dashboard summary bundle", "Dashboard capper panels", "/cappers page bundle",
      // The gate is FIXED (an existence probe per feed league); the write is a pass over every user's picks on the slate.
      "Pick count (plan limit)", "Live snapshots write (writeSnapshots)",
    ].sort()
  );
  expect(
    "I: the UNCLASSIFIABLE labels (one-offs)",
    byScope("unclassifiable"),
    ["Heavy Consensus history (manual all-history backfill)", "Migrate deploy (build-time)", "Pick uniqueKey backfill (cursor read)", "Pick uniqueKey write", "Zone model game results (removed feature)"].sort()
  );

  // A two-day window, two active users: one FIXED row, one PER-USER row, one unlabeled row, a grouped variant.
  const now = new Date("2026-12-07T12:00:00Z");
  const grading = fixture("grading pending findMany (due candidates, projected, #B)");
  const raw: RawSnapshot = {
    statsReset: new Date(now.getTime() - 2 * 86_400_000),
    dealloc: 0,
    totalRows: 2000,
    statementCount: 40,
    rowsAll: 2000,
    execAll: 10_000,
    activeUsers: 2,
    top: [
      { queryid: "fx", query: fixture("feed health upsert"), calls: 100, rows: 100, totalExecMs: 6000 },
      { queryid: "pu", query: fixture("My Parlays legs by ticket ids"), calls: 50, rows: 1000, totalExecMs: 1000, variants: 24 },
      { queryid: "gr", query: grading, calls: 10, rows: 500, totalExecMs: 2500 },
      { queryid: "un", query: "SELECT x FROM picks WHERE y = $1", calls: 5, rows: 400, totalExecMs: 500 },
    ],
  };
  const view = buildMonitorView(raw, 500, now);
  const pu = view.rows.find((r) => r.queryid === "pu")!;
  expect("F: a grouped row keeps its variant count", [pu.variants, view.rows.find((r) => r.queryid === "gr")!.variants], [24, 1]);
  expect("F: the report names the grouped variants", formatClaudeReport(view).includes("queryid pu (+23 IN-list variants grouped), PER-USER, calls 50"), true);
  expect("J: top by execution time, highest first", view.topByExec.map((r) => r.queryid), ["fx", "gr", "pu", "un"]);
  const report = formatClaudeReport(view);
  expect("J: the report lists it next to the bytes ranking, with its share", report.includes("Top 4 by total execution time (all public-table statements: 10,000 ms):") && report.includes("1. Feed health upsert - 6,000 ms (60%), 100 calls, 60 ms/call"), true);

  const s = view.scopes;
  expect("I: class counts", [s.fixed.statements, s.perUser.statements, s.unclassifiable.statements], [1, 2, 1]);
  expect("I: class rows", [s.fixed.rows, s.perUser.rows, s.unclassifiable.rows], [100, 1500, 400]);
  expect("I: the pool covers all rows here", s.rowCoverage, 1);
  expect("I: FIXED bytes per day = bytes / 2 days (a write is 0 bytes)", s.fixedPerDay, 0);
  const perUserBytes = pu.estBytes + view.rows.find((r) => r.queryid === "gr")!.estBytes;
  expect("I: PER-USER per active user per day = bytes / 2 days / 2 users", s.perUserPerActiveUserPerDay, perUserBytes / 2 / 2);
  expect("I: projection = FIXED + PER-USER x 10k, x30 a month", [s.projectedPerDay, s.projectedPerMonth], [(perUserBytes / 4) * PROJECTION_USERS, (perUserBytes / 4) * PROJECTION_USERS * 30]);
  const lines = formatScopeReport(s);
  expect("I: the report names the per-user source", lines.some((l) => l.includes("2 active users = distinct users with a live_snapshots row since the reset's Eastern day")), true);
  expect("I: ...and the projection line", lines.some((l) => l.startsWith(`Projection at 10,000 active users: FIXED ~0 B/day + PER-USER `)), true);
  const noReset = buildScopeBreakdown(view.rows, { rowsAll: undefined, activeUsers: undefined }, null);
  expect("I: no reset time or users -> no projection, said plainly", [noReset.projectedPerDay, formatScopeReport(noReset).at(-1)], [null, "Projection: unavailable (stats reset time or active-user count unknown)."]);
  expect("formatLargeBytes: GB above 1 GiB (the projection); formatBytes keeps MB", [formatLargeBytes(3.5 * 1024 ** 3), formatBytes(2 * 1024 ** 3)], ["3.5 GB", "2,048 MB"]);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAll DB Monitor checks passed.");
