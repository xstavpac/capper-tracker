// Ops console red dots and the shared "Copy for Claude" format: the pure
// rules (admin-status.ts), the report formatter (admin-report.ts), and the
// wiring (cached summary read after the gate; dot with its reason on hover),
// checked at source level.
//
// Pure, no DB. Run with:
//   npx tsx src/lib/admin-status-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkFailedAlert, rowThresholdDotAlert } from "@/lib/admin-status";
import { formatAdminReport, maskIdentifiers, shortId } from "@/lib/admin-report";
import { BASELINE_UNLABELED_MARK, rowThresholdAlerts, type CounterRow } from "@/lib/db-monitor";
import { ADMIN_STATUS_CACHE_SECONDS, DB_ROW_THRESHOLD_DEFAULT } from "@/lib/admin-thresholds";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}
// ---- 1. DB Monitor dot (counters + snapshot labels, no statement text) ----
{
  const dot = (counters: CounterRow[]) => rowThresholdDotAlert(rowThresholdAlerts(counters, DB_ROW_THRESHOLD_DEFAULT));
  const c = (queryid: string, label: string | null, calls: number, rows: number): CounterRow => ({ queryid, label, calls, rows });

  // The 2026-10-19 prod shape: three expected-heavy cron reads well over 500
  // avg rows (what the SQL cut returns), labelled by the daily snapshot - no dot.
  expect(
    "prod-like counters: expected-heavy reads under their ceiling -> no dot",
    dot([c("1", "Odds for tendencies", 6, 9881), c("2", "Game observations (model)", 2, 3028), c("3", "Decay-delta persisted ids", 1, 1250)]),
    null
  );
  expect(
    "over-threshold statements -> count plus the first (largest average) one's label and reason",
    dot([c("1", "Tendency game results", 2, 1400), c("2", BASELINE_UNLABELED_MARK, 1, 600)]),
    "2 statements over the row threshold; first: Tendency game results - Averages 700 rows/call (threshold 500)"
  );
  expect("one statement reads singular; the unlabeled mark reads Unlabeled", dot([c("1", BASELINE_UNLABELED_MARK, 1, 900)]), "1 statement over the row threshold; first: Unlabeled - Averages 900 rows/call (threshold 500)");
  expect("a statement the snapshot hasn't classified yet (NULL label) raises nothing", dot([c("1", null, 1, 90000)]), null);
  expect("no counters -> no dot", dot([]), null);
  expect("a thrown check -> a dot that says so", checkFailedAlert(new Error("first line\nconnection refused")), "Status check failed: connection refused");
}

// ---- 2. Report format ----
{
  const text = formatAdminReport({
    title: "Grading report - test",
    header: ["Pending: 3", "Stuck: 1"],
    sections: [
      {
        heading: "Stuck pending",
        items: [
          { title: "NFL MONEYLINE - Opm Home Hawks ML", flags: ["final 4h ago, still PENDING"], lines: ["pick " + shortId("clx9k2m3n4p5q6r7s8t9u0v1w"), "reason: player not found in box score"] },
          { title: "MLB TOTAL - Over 8.5" },
        ],
      },
      { heading: "Fuzzy graded, 14 days", items: [], empty: "none" },
    ],
  });
  expect("report: DB Monitor shape", text.split("\n"), [
    "Grading report - test",
    "Pending: 3",
    "Stuck: 1",
    "",
    "Stuck pending:",
    "1. [FLAG] NFL MONEYLINE - Opm Home Hawks ML",
    "   [FLAG] final 4h ago, still PENDING",
    "   pick …9u0v1w",
    "   reason: player not found in box score",
    "2. MLB TOTAL - Over 8.5",
    "",
    "Fuzzy graded, 14 days:",
    "   none",
  ]);
  expect("shortId keeps 6 characters", shortId("clx9k2m3n4p5q6r7s8t9u0v1w"), "…9u0v1w");
  expect(
    "maskIdentifiers: emails, cuids, uuids; bet text otherwise untouched",
    maskIdentifiers("Yankees -1.5 (+120) by someone@example.com id clx9k2m3n4p5q6r7s8t9u0v1w ref 3f2b8c1e-9d4a-4b6f-8e2a-1c3d5e7f9a0b 2u 12345678"),
    "Yankees -1.5 (+120) by <redacted> id <redacted> ref <redacted> 2u 12345678"
  );
  expect("... applied to the whole report", formatAdminReport({ title: "t", header: ["x@y.io"], sections: [] }), "t\n<redacted>");
}

// ---- 3. Wiring (source-level) ----
{
  const root = join(__dirname, "..", "..");
  const src = (p: string) => readFileSync(join(root, p), "utf8");

  const layout = src("src/app/(app)/admin/layout.tsx");
  const gateAt = layout.indexOf("await requireAdminOpsPage()");
  const statusAt = layout.indexOf("await getAdminStatus()");
  expect("layout: the status summary is read, after the gate", [gateAt >= 0, statusAt > gateAt], [true, true]);
  expect("layout: passes it to the tab row", /<AdminTabs alerts=\{alerts\} \/>/.test(layout), true);

  const status = src("src/server/data/admin-status.ts");
  expect(
    "summary: one cached entry under cacheKeys.adminStatus() for ADMIN_STATUS_CACHE_SECONDS",
    /cachedByTag\(cacheKeys\.adminStatus\(\), ADMIN_STATUS_CACHE_SECONDS, loadAdminStatus\)/.test(status),
    true
  );
  expect("summary: cache TTL is a few minutes", ADMIN_STATUS_CACHE_SECONDS >= 60 && ADMIN_STATUS_CACHE_SECONDS <= 300, true);
  expect("summary: each check is caught on its own", /catch \(err\) \{\s*return \[c\.tab, checkFailedAlert\(err\)\]/.test(status), true);
  expect(
    "summary: the DB Monitor check is the counters-only read at the default threshold, not the page's text read",
    [
      /rowThresholdAlerts\(await loadRowThresholdCounters\(DB_ROW_THRESHOLD_DEFAULT\), DB_ROW_THRESHOLD_DEFAULT\)/.test(status),
      /loadDbMonitorSnapshot/.test(status),
    ],
    [true, false]
  );

  const tabs = src("src/components/admin/admin-tabs.tsx");
  expect("dot: hover shows the reason (title), screen readers get it too", [/title=\{alert\}/.test(tabs), /needs attention: \{alert\}/.test(tabs)], [true, true]);

  const dbPage = src("src/app/(app)/admin/db-monitor/page.tsx");
  expect("DB Monitor uses the shared Copy for Claude controls", /from "@\/components\/admin\/report-controls"/.test(dbPage), true);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAdmin status checks passed.");
