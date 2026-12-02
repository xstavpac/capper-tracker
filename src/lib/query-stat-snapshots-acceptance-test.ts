// Daily pg_stat_statements snapshot (cron db-stats-snapshot): which statements are
// tracked, the delta between two snapshots (including a stats reset in between),
// the trend view and report, and the wiring (cron auth, migration, page), checked at
// source level. Pure, no DB. Run with:
//   npx tsx src/lib/query-stat-snapshots-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  TRACKED_LABELS,
  RECENT_SWINGS_LINES_LABEL,
  RECENT_SWINGS_SCORES_LABEL,
  trackedLabelFor,
  baselineLabelFor,
  needsClassification,
  planSnapshot,
  mergeByQueryid,
  buildTrends,
  formatTrendReport,
  type Baseline,
  type CurrentStat,
  type DailyRow,
} from "@/lib/query-stat-snapshots";
import { STATEMENT_FIXTURES } from "@/lib/db-monitor-fixtures";
import { BASELINE_UNLABELED_MARK as MARK } from "@/lib/db-monitor";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}
const root = join(__dirname, "..", "..");
const src = (p: string) => readFileSync(join(root, p), "utf8");

// ---- 1. Which statements are tracked ----
{
  const wanted = [
    "Board window",
    "Capper names (import / find-or-create)",
    "Capper roster",
    "Heavy Consensus rate (per user)",
    "Heavy Consensus stored ids",
    "Heavy Consensus history (nightly / backfill)",
  ];
  expect("tracked list = the named queries + the two recent-swings reads", TRACKED_LABELS, [...wanted, RECENT_SWINGS_SCORES_LABEL, RECENT_SWINGS_LINES_LABEL]);
  // Every real captured statement of a tracked monitor label is tracked; nothing else is.
  for (const fx of STATEMENT_FIXTURES) {
    // The recent-swings stored-lines read has a monitor label too; its as-sent text still matches its own tracked fingerprint.
    const expected = fx.expectLabel && (wanted.includes(fx.expectLabel) || fx.expectLabel === RECENT_SWINGS_LINES_LABEL) ? fx.expectLabel : null;
    expect(`fixture ${fx.name}: tracked as ${expected}`, trackedLabelFor(fx.sql), expected);
  }
  for (const label of wanted) expect(`a captured fixture exists for "${label}"`, STATEMENT_FIXTURES.some((f) => f.expectLabel === label), true);

  // The recent-swings SQL, taken from the source with each ${...} turned into $1.
  const swings = src("src/server/data/recent-swings.ts");
  const sql = (fn: string) => {
    const start = swings.indexOf(fn);
    const open = swings.indexOf("Prisma.sql`", start) + "Prisma.sql`".length;
    return swings.slice(open, swings.indexOf("`);", open)).replace(/\$\{[^}]*\}/g, "$1");
  };
  expect("readScores statement is tracked as recent swings (scores)", trackedLabelFor(sql("async function readScores")), RECENT_SWINGS_SCORES_LABEL);
  expect("readStoredLines statement is tracked as recent swings (stored lines)", trackedLabelFor(sql("export async function readStoredLines")), RECENT_SWINGS_LINES_LABEL);
  expect("an unrelated statement is not tracked", trackedLabelFor('SELECT "users"."id" FROM "users" WHERE "users"."supabaseId" = $1'), null);
}

// ---- 2. The delta ----
{
  const BOARD = "Board window";
  const ROSTER = "Capper roster";
  // Texts are only consulted for queryids with no baseline; this classifier stands in for the SQL text.
  const classify = (q: string) => (q === "board" ? BOARD : q === "roster" ? ROSTER : null);
  const cur = (queryid: string, calls: number, rows: number, query: string | null = null): CurrentStat => ({ queryid, calls, rows, query });
  const base = (queryid: string, label: string | null, calls: number, rows: number): Baseline => ({ queryid, label, calls, rows });
  const dailyOf = (p: ReturnType<typeof planSnapshot>, label: string) => p.daily.find((d) => d.label === label);

  const first = planSnapshot([cur("1", 100, 5000, "board"), cur("2", 7, 7, "other")], [], classify);
  expect("first run: baselines only, no daily rows", [first.firstRun, first.daily, first.baselines.map((b) => [b.queryid, b.label, b.calls, b.rows])], [true, [], [["1", BOARD, 100, 5000], ["2", null, 7, 7]]]);

  const second = planSnapshot([cur("1", 160, 8000), cur("2", 9, 9), cur("3", 10, 100, "roster")], [base("1", BOARD, 100, 5000), base("2", null, 7, 7)], classify);
  expect("second run: delta = current - baseline per label", [dailyOf(second, BOARD)?.calls, dailyOf(second, BOARD)?.rows, dailyOf(second, BOARD)?.avgRows, dailyOf(second, BOARD)?.statsReset], [60, 3000, 50, false]);
  expect("a queryid new since last run counts in full", [dailyOf(second, ROSTER)?.calls, dailyOf(second, ROSTER)?.rows], [10, 100]);
  expect("untracked statements add nothing", second.daily.reduce((n, d) => n + d.calls, 0), 70);
  expect("every tracked label gets a row (zeros included)", second.daily.map((d) => d.label), TRACKED_LABELS);
  expect("a tracked label with no calls has avg 0, not NaN", dailyOf(second, "Heavy Consensus stored ids")?.avgRows, 0);

  const reset = planSnapshot([cur("1", 4, 40)], [base("1", BOARD, 160, 8000), base("9", ROSTER, 5, 5)], classify);
  expect("counter below baseline: no negative delta; post-reset counters count, day marked statsReset", [dailyOf(reset, BOARD)?.calls, dailyOf(reset, BOARD)?.rows, dailyOf(reset, BOARD)?.statsReset], [4, 40, true]);
  expect("a baseline whose statement vanished is stale", reset.staleQueryids, ["9"]);
  expect("the new baseline is the current counter (next run subtracts from it)", reset.baselines, [{ queryid: "1", label: BOARD, calls: 4, rows: 40 }]);
  const afterReset = planSnapshot([cur("1", 10, 100)], reset.baselines.map((b) => base(b.queryid, b.label, b.calls, b.rows)), classify);
  expect("the run after a reset is a normal delta", [dailyOf(afterReset, BOARD)?.calls, dailyOf(afterReset, BOARD)?.rows, dailyOf(afterReset, BOARD)?.statsReset], [6, 60, false]);

  const rowsOnly = planSnapshot([cur("1", 200, 10)], [base("1", BOARD, 100, 5000)], classify);
  expect("rows counter going down alone is also a reset", dailyOf(rowsOnly, BOARD)?.statsReset, true);

  const merged = planSnapshot([cur("1", 110, 1100), cur("4", 5, 50)], [base("1", BOARD, 100, 1000), base("4", BOARD, 0, 0)], classify);
  expect("several queryids of one label (IN-list lengths) sum into one row", [dailyOf(merged, BOARD)?.calls, dailyOf(merged, BOARD)?.rows], [15, 150]);

  // Only changed baselines are written (the cron used to rewrite ~3.9k rows a day).
  const quiet = planSnapshot([cur("1", 100, 5000), cur("2", 7, 7), cur("3", 9, 90)], [base("1", BOARD, 100, 5000), base("2", MARK, 7, 7), base("3", MARK, 8, 80)], classify);
  expect("unchanged counters and label -> no baseline write; changed ones are written", [quiet.baselines.map((b) => b.queryid), quiet.statements], [["3"], 3]);
}

// ---- 2b. Relabelling ----
{
  const cur = (queryid: string, calls: number, rows: number, query: string | null = null): CurrentStat => ({ queryid, calls, rows, query });
  const base = (queryid: string, label: string | null, calls: number, rows: number): Baseline => ({ queryid, label, calls, rows });
  const swingsProd = STATEMENT_FIXTURES.find((f) => f.name.startsWith("recent swings, stored lines"))!.sql.replace("g.elem->>'id'", "g.elem->>$6");
  expect("baselineLabelFor: production's stored-lines text ($6, not 'id') is tracked now", [trackedLabelFor(swingsProd), baselineLabelFor(swingsProd)], [RECENT_SWINGS_LINES_LABEL, RECENT_SWINGS_LINES_LABEL]);
  const oddsRow = STATEMENT_FIXTURES.find((f) => f.name.startsWith("odds snapshot full row"))!.sql;
  expect("baselineLabelFor: an untracked statement stores its monitor label", baselineLabelFor(oddsRow), "Odds snapshot full row");
  expect("baselineLabelFor: no label at all -> the unlabeled mark", baselineLabelFor('SELECT "x"."a" FROM "public"."odds_alt_line_fetches" WHERE 1 = 1'), MARK);
  expect("needsClassification: NULL and older marks yes; labels and the current mark no", [null, "(unlabeled v0)", MARK, "Board window"].map(needsClassification), [true, true, false, false]);

  // The live case: a stored-lines baseline written with label NULL by the old fingerprint.
  // The cron sends its text (label IS NULL); the delta since the baseline counts under the label.
  const fixed = planSnapshot([cur("s", 40, 4000, swingsProd), cur("o", 9, 9, oddsRow), cur("b", 5, 5)], [base("s", null, 29, 3000), base("o", null, 9, 9), base("b", "Board window", 5, 5)]);
  expect("a NULL-label baseline whose statement now matches is relabelled", fixed.baselines.map((b) => [b.queryid, b.label]), [["s", RECENT_SWINGS_LINES_LABEL], ["o", "Odds snapshot full row"]]);
  expect("... its delta counts under the tracked label that run", [fixed.daily.find((d) => d.label === RECENT_SWINGS_LINES_LABEL)?.calls, fixed.daily.find((d) => d.label === RECENT_SWINGS_LINES_LABEL)?.rows], [11, 1000]);
  expect("... and the run reports how many it relabelled", fixed.relabeled, 2);
  const kept = planSnapshot([cur("b", 6, 6, oddsRow)], [base("b", "Board window", 5, 5)]);
  expect("a labelled baseline keeps its label even if text arrives", kept.baselines.map((b) => b.label), ["Board window"]);
  const noText = planSnapshot([cur("n", 2, 2)], [base("n", null, 1, 1)]);
  expect("no text sent -> label stays NULL (not guessed)", noText.baselines.map((b) => b.label), [null]);
}

// ---- 3. Trend view and report ----
{
  const row = (date: string, label: string, calls: number, rows: number, statsReset = false): DailyRow => ({ date, label, calls, rows, avgRows: calls ? rows / calls : 0, statsReset });
  const trends = buildTrends([row("2026-11-11", "Board window", 10, 900), row("2026-11-10", "Board window", 10, 100), row("2026-11-11", "Capper roster", 2, 40, true)]);
  const board = trends.find((t) => t.label === "Board window")!;
  expect("days are oldest first", board.days.map((d) => d.date), ["2026-11-10", "2026-11-11"]);
  expect("totals, avg and peak", [board.totalCalls, board.totalRows, board.avgRows, board.peak?.date], [20, 1000, 50, "2026-11-11"]);
  expect("every tracked label appears, even with no days", trends.map((t) => t.label), TRACKED_LABELS);
  const report = formatTrendReport(trends);
  expect("report names the peak day and marks a reset day", [report.includes("peak day 2026-11-11: 900 rows"), report.includes("(reset)")], [true, true]);
  expect("empty report says so", formatTrendReport(buildTrends([])).includes("No snapshots recorded yet."), true);
}

// ---- 4. Wiring ----
{
  const route = src("src/app/api/cron/db-stats-snapshot/route.ts");
  expect("cron checks CRON_SECRET before logging/running", route.indexOf("isAuthorizedCronRequest(") > -1 && route.indexOf("isAuthorizedCronRequest(") < route.indexOf("runCronLogged("), true);
  const data = src("src/server/data/query-stat-snapshots.ts");
  expect(
    "the snapshot read is one statement against pg_stat_statements, text only for queryids that need labelling (needsClassification's SQL twin)",
    [
      data.includes("extensions.pg_stat_statements"),
      /CASE WHEN b\.queryid IS NULL OR b\.label IS NULL OR \(b\.label LIKE '\(unlabeled%' AND b\.label <> \$\{BASELINE_UNLABELED_MARK\}\)\s+THEN min\(s\.query\) END/.test(data),
    ],
    [true, true]
  );
  expect("scope: every public-table statement (the monitor's pg_tables regex), the monitor's own read left out", [/FROM pg_tables WHERE schemaname = 'public'/.test(data), data.includes("NOT LIKE '%pg_stat_statements%'")], [true, true]);
  expect("deletes touch only the snapshot tables", (data.match(/DELETE FROM (\w+)/g) ?? []).sort(), ["DELETE FROM query_stat_baselines", "DELETE FROM query_stat_daily"]);
  const mig = src("prisma/migrations/20261110120000_add_query_stat_snapshots/migration.sql");
  expect("migration is additive and enables RLS on both tables", [!/\bDROP\b/i.test(mig), (mig.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length], [true, 2]);
  const page = src("src/app/(app)/admin/db-monitor/page.tsx");
  expect("page shows the trend and adds it to Copy for Claude", [page.includes("<QueryTrendPanel"), page.includes("formatTrendReport(trends)")], [true, true]);
  expect("tracked queries' source files do not import the snapshot module (purely additive)", ["src/server/data/picks.ts", "src/server/data/recent-swings.ts"].some((f) => src(f).includes("query-stat-snapshots")), false);
}

// ---- duplicate queryids (pg_stat_statements has one row per role / toplevel) ----
{
  const BOARD = "Board window";
  const classify = (q: string) => (q === "board" ? BOARD : null);
  const cur = (queryid: string, calls: number, rows: number, query: string | null = null): CurrentStat => ({ queryid, calls, rows, query });
  const base = (queryid: string, label: string | null, calls: number, rows: number): Baseline => ({ queryid, label, calls, rows });
  expect(
    "mergeByQueryid sums counters per queryid and keeps the first text",
    mergeByQueryid([cur("1", 10, 100), cur("2", 1, 1), cur("1", 5, 50, "board")]),
    [cur("1", 15, 150, "board"), cur("2", 1, 1)]
  );
  // The 2026-12-02 cron failure: queryid 1 run by two roles reached the baseline upsert twice.
  const plan = planSnapshot([cur("1", 60, 600), cur("1", 40, 400), cur("2", 3, 3, "board"), cur("2", 2, 2)], [base("1", BOARD, 90, 900), base("2", null, 0, 0)], classify);
  const ids = plan.baselines.map((b) => b.queryid);
  expect("every baseline to upsert has a distinct queryid", ids.length, new Set(ids).size);
  expect("summed counters become the baseline", plan.baselines.find((b) => b.queryid === "1"), { queryid: "1", label: BOARD, calls: 100, rows: 1000 });
  expect("the day's delta uses the summed counters (no false reset)", (({ calls, rows, statsReset }) => ({ calls, rows, statsReset }))(plan.daily.find((d) => d.label === BOARD)!), { calls: 15, rows: 105, statsReset: false });
  expect("statements counts queryids, not role rows", plan.statements, 2);
  const data = src("src/server/data/query-stat-snapshots.ts");
  expect("the snapshot read returns one row per queryid (GROUP BY, summed counters)", [/GROUP BY s.queryid, b.queryid, b.label/.test(data), data.includes("sum(s.calls)::float8 AS calls"), data.includes("sum(s.rows)::float8 AS rows")], [true, true, true]);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nQuery-stat snapshot checks passed.");
