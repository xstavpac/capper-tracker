// Admin DB Health tab: parsing the page read's compact rows, the red-dot rules and
// thresholds, the spiller label fallback, the Copy for Claude export, and the wiring
// (tab entry, shared cached status statement, read-only SQL), checked at source level.
//
// Pure, no DB. Run with:
//   npx tsx src/lib/db-health-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  dbHealthAlerts,
  dbHealthDotAlert,
  formatDbHealthReport,
  formatRatio,
  hitRatio,
  isDeadTupleAlert,
  parseDbHealthRow,
  spillerLabel,
  statusFromSnapshot,
  type DbHealthStatus,
  type RawDbHealthRow,
} from "@/lib/db-health";
import { BASELINE_UNLABELED_MARK } from "@/lib/db-monitor";
import { STATEMENT_FIXTURES } from "@/lib/db-monitor-fixtures";
import { ADMIN_TABS } from "@/lib/admin-tabs";
import { DB_HEALTH_PAGE_SQL } from "@/server/data/db-health";
import {
  DB_HEALTH_CONNECTIONS_MAX_SHARE,
  DB_HEALTH_DEAD_TUPLE_MAX_SHARE,
  DB_HEALTH_DEAD_TUPLE_MIN_ROWS,
  DB_HEALTH_IDLE_IN_TX_MAX_SECONDS,
  DB_HEALTH_STATEMENT_CHARS,
} from "@/lib/admin-thresholds";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

// ---- 1. thresholds ----
expect("thresholds: 5 min idle in tx, 80% connections, 20% dead over 10k rows", [DB_HEALTH_IDLE_IN_TX_MAX_SECONDS, DB_HEALTH_CONNECTIONS_MAX_SHARE, DB_HEALTH_DEAD_TUPLE_MAX_SHARE, DB_HEALTH_DEAD_TUPLE_MIN_ROWS], [300, 0.8, 0.2, 10000]);

// ---- 2. red-dot rules ----
{
  const ok: DbHealthStatus = { maxConnections: 60, connections: 8, oldestIdleInTxSec: null, deadTupleTables: [] };
  expect("healthy -> no dot", dbHealthDotAlert(ok), null);

  expect("idle in tx exactly 5 min -> no dot (over, not at)", dbHealthDotAlert({ ...ok, oldestIdleInTxSec: 300 }), null);
  expect("idle in tx 7 min -> dot", dbHealthDotAlert({ ...ok, oldestIdleInTxSec: 420 }), "A session has been idle in transaction for 7m (over 5m)");

  expect("48 of 60 connections (exactly 80%) -> no dot", dbHealthDotAlert({ ...ok, connections: 48 }), null);
  expect("49 of 60 connections -> dot", dbHealthDotAlert({ ...ok, connections: 49 }), "49 of 60 connections in use (82%, over 80%)");
  expect("max_connections unknown (0) -> no connection dot", dbHealthDotAlert({ ...ok, maxConnections: 0, connections: 5 }), null);

  const t = (name: string, liveRows: number, deadRows: number) => ({ name, liveRows, deadRows });
  expect("dead 25% of 80k live -> dead-tuple alert", isDeadTupleAlert(t("picks", 80000, 20000)), true);
  expect("dead exactly 20% -> no alert", isDeadTupleAlert(t("picks", 80000, 16000)), false);
  expect("small table (10k live, not over) -> never judged", isDeadTupleAlert(t("cappers", 10000, 9000)), false);
  expect("dead-tuple reason", dbHealthDotAlert({ ...ok, deadTupleTables: [t("picks", 80000, 20000)] }), "picks: 20,000 dead tuples, 25% of 80,000 live rows (over 20%)");
  expect("SQL-cut rows are re-checked: a row under the threshold raises nothing", dbHealthDotAlert({ ...ok, deadTupleTables: [t("picks", 80000, 100)] }), null);

  const many: DbHealthStatus = { maxConnections: 60, connections: 59, oldestIdleInTxSec: 3700, deadTupleTables: [t("picks", 80000, 20000)] };
  expect("several -> idle-in-tx first, connections, then tables", dbHealthAlerts(many).length, 3);
  expect("several -> first reason plus how many more", dbHealthDotAlert(many), "A session has been idle in transaction for 1h 1m (over 5m) (+2 more)");
}

// ---- 3. spiller labels: stored label first, else labelFor on the full text ----
{
  const boardWindow = STATEMENT_FIXTURES.find((f) => f.expectLabel === "Board window")!;
  expect("stored label wins (no text needed)", spillerLabel("Odds for tendencies", null), "Odds for tendencies");
  expect("stored unlabeled mark -> Unlabeled (null)", spillerLabel(BASELINE_UNLABELED_MARK, boardWindow.sql), null);
  expect("no stored label + full text -> labelFor", spillerLabel(null, boardWindow.sql), "Board window");
  expect("no stored label, no full text (not a public-table statement) -> null", spillerLabel(null, null), null);
}

// ---- 4. parsing the compact row ----
const raw: RawDbHealthRow = {
  dbBytes: 2_147_483_648,
  tables: [
    ["odds_snapshots", 900_000_000, 10_000_000, 880_000_000, 10_000_000, 3200, 120, 9000, 3200, 10, 1764576000, true, 1764579600, false],
    ["picks", 300_000_000, 200_000_000, 0, 100_000_000, 80000, 50, 99999, 80000, 20000, null, false, null, false],
    ["auth.users", 100_000, 50_000, 8192, 41_808, -1, 3, null, 2, 0, null, false, null, false],
  ],
  deadTuples: [["picks", 80000, 20000]],
  unusedIndexes: [["picks_notes_idx", "picks", 12_582_912]],
  unusedIndexTotals: [4, 20_000_000],
  tableCache: [9900, 100],
  indexCache: [0, 0],
  temp: [12, 52_428_800, "2026-10-26T00:00:00+00:00"],
  statementsReset: "2026-10-26T00:00:00.000Z",
  spillers: [
    ["123", "Odds for tendencies", 40, 1000, 0, "SELECT 'someone@example.com' FROM x", null],
    ["-456", null, 2, 500, 500, "WITH w(win) AS (VALUES ($1::text))", null],
  ],
  connections: { max: 60, total: 8, byState: { idle: 7, active: 1 }, idleInTx: 0, oldestIdleInTxSec: null, oldestActiveSec: 0 },
};
const readAt = new Date("2026-12-01T22:00:00Z");
const snap = parseDbHealthRow(raw, readAt);
expect("tables parsed, TOAST kept", [snap.tables[0].name, snap.tables[0].toastBytes, snap.tables[0].estRows], ["odds_snapshots", 880_000_000, 3200]);
expect("never-analyzed table: reltuples -1 -> unknown; no indexes -> idx_scan null", [snap.tables[2].estRows, snap.tables[2].idxScan], [null, null]);
expect("vacuum epoch -> Date, auto flags kept", [snap.tables[0].lastVacuum?.toISOString(), snap.tables[0].lastVacuumAuto, snap.tables[0].lastAnalyzeAuto], ["2025-12-01T08:00:00.000Z", true, false]);
expect("temp stats_reset parsed", snap.temp.statsReset?.toISOString(), "2026-10-26T00:00:00.000Z");
expect("spiller literal redacted", snap.spillers[0].text, "SELECT '<redacted>' FROM x");
expect("cache ratio, and n/a with no traffic", [formatRatio(hitRatio(snap.tableCache)), formatRatio(hitRatio(snap.indexCache))], ["99.00%", "n/a"]);
expect("empty lists parse to []", parseDbHealthRow({ ...raw, tables: null, deadTuples: null, unusedIndexes: null, spillers: null, unusedIndexTotals: null, tableCache: null, indexCache: null, temp: null }, readAt).tables, []);
expect("page and dot judge the same fields", dbHealthDotAlert(statusFromSnapshot(snap)), "picks: 20,000 dead tuples, 25% of 80,000 live rows (over 20%)");

// ---- 5. Copy for Claude ----
{
  const report = formatDbHealthReport(snap, { deployedSha: "abc1234" });
  const lines = report.split("\n");
  expect("report title line", lines[0], "DB Health report - catalog sizes, table/index stats, cache, temp and connections (read-only)");
  expect("read timestamp + deployed SHA in the header", [lines[1], lines[2]], ["Read at: 2026-12-01 22:00:00 UTC", "Deployed commit: abc1234"]);
  expect("database size header", lines[3], "Database size: 2,048 MB");
  expect("alerts counted", lines.includes("Alerts: 1"), true);
  expect("alert item flagged", report.includes("1. [FLAG] picks: 20,000 dead tuples, 25% of 80,000 live rows (over 20%)"), true);
  expect("table item: sizes", report.includes("1. odds_snapshots - total 858.3 MB (heap 9.54 MB, TOAST 839.2 MB, indexes 9.54 MB)"), true);
  expect("table item: scans + vacuum/analyze", report.includes("   last vacuum 2025-12-01 08:00 UTC (auto), last analyze 2025-12-01 09:00 UTC (manual)"), true);
  expect("bloated table flagged in the table list", report.includes("2. [FLAG] picks - total"), true);
  expect("unused index line", report.includes("1. picks_notes_idx on picks - 12 MB"), true);
  expect("unused totals in heading", report.includes("Unused non-unique indexes (idx_scan = 0 since 2026-10-26 00:00 UTC): 4, 19.1 MB in all; largest 1"), true);
  expect("spiller item: label, queryid, calls, temp", report.includes("1. Odds for tendencies - queryid 123, calls 40, temp blocks written 1,000 (~7.81 MB), read 0"), true);
  expect("unlabeled spiller", report.includes("2. Unlabeled - queryid -456"), true);
  expect("emails never exported", report.includes("example.com"), false);
  expect("connections", report.includes("1. 8 of 60 max_connections in use (13%)") && report.includes("   by state: idle 7, active 1") && report.includes("   idle in transaction: 0, oldest none"), true);
  expect("no SHA -> says unknown", formatDbHealthReport(snap).split("\n")[2], "Deployed commit: unknown (VERCEL_GIT_COMMIT_SHA not set)");
  expect("healthy export says Alerts: none", formatDbHealthReport({ ...snap, deadTupleTables: [], tables: [] }).includes("Alerts: none"), true);
}

// ---- 6. wiring, at source level ----
{
  const root = join(__dirname, "..", "..");
  const src = (p: string) => readFileSync(join(root, p), "utf8");
  const tab = ADMIN_TABS.find((t) => t.key === "db-health");
  expect("tab entry", tab && [tab.href, tab.label], ["/admin/db-health", "DB Health"]);

  const page = src("src/app/(app)/admin/db-health/page.tsx");
  expect("page calls the gate before the read", page.indexOf("await requireAdminOpsPage()") >= 0 && page.indexOf("await requireAdminOpsPage()") < page.indexOf("await loadDbHealthSnapshot()"), true);
  expect("page: no polling or client refresh", /setInterval|router\.refresh|revalidate\s*=/.test(page), false);

  const data = src("src/server/data/db-health.ts");
  const code = data.replace(/\/\/[^\n]*/g, "");
  expect("never resets stats", /pg_stat_reset|pg_stat_statements_reset/.test(code), false);
  expect("read-only: no writes", /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|VACUUM|ANALYZE)\s/i.test(code.replace(/last_(auto)?(vacuum|analyze)/g, "")), false);
  // The SQL Postgres actually gets (Prisma.sql takes the template's cooked strings, so a
  // regex backslash has to be doubled in the source to survive).
  const sent = DB_HEALTH_PAGE_SQL.text;
  expect("statement text truncated in SQL, whitespace regex intact", sent.includes("left(regexp_replace(q.query, '\\s+', ' ', 'g'),") && DB_HEALTH_STATEMENT_CHARS === 120, true);
  expect("public-table pattern keeps its \\w and \\.", sent.includes(`'(^|[^.\\w"]|"?public"?\\.)"?('`) && sent.includes(`')"?($|[^\\w"])'`), true);
  expect("unused indexes: public schema only", sent.includes("WHERE i.schemaname = 'public' AND i.idx_scan = 0 AND NOT x.indisunique AND NOT x.indisprimary"), true);
  expect("page SQL params: list sizes + thresholds", DB_HEALTH_PAGE_SQL.values, [15, 5, 120, 10000, 0.2, 10, 15]);
  expect("spillers ranked from the text-free counters", code.includes("extensions.pg_stat_statements(false) s"), true);

  const status = src("src/server/data/admin-status.ts");
  expect("dot rides the shared cached status statement", status.includes('${DB_HEALTH_STATUS_SQL} AS "dbHealth"') && status.includes('tab: "db-health"'), true);
  expect("status fragment has no statement text", /pg_stat_statements|query\b/.test(data.slice(data.indexOf("DB_HEALTH_STATUS_SQL = "), data.indexOf("export type DbHealthStatusJson"))), false);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll DB Health checks passed");
