// Pure half of the admin DB Health tab: parsing the page read's compact rows,
// the red-dot rules, formatting and the "Copy for Claude" report. The reads are
// in src/server/data/db-health.ts; every threshold is in src/lib/admin-thresholds.ts.
import {
  DB_HEALTH_CONNECTIONS_MAX_SHARE,
  DB_HEALTH_DEAD_TUPLE_MAX_SHARE,
  DB_HEALTH_DEAD_TUPLE_MIN_ROWS,
  DB_HEALTH_IDLE_IN_TX_MAX_SECONDS,
} from "@/lib/admin-thresholds";
import { formatAdminReport, type ReportItem } from "@/lib/admin-report";
import { describeStatement, formatBytes, formatDuration, formatNumber, isUnlabeledMark, labelFor, redactLiterals } from "@/lib/db-monitor";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type TableHealth = {
  name: string;
  totalBytes: number;
  heapBytes: number;
  toastBytes: number;
  indexBytes: number;
  // pg_class.reltuples; null when the table was never analyzed (-1).
  estRows: number | null;
  seqScan: number;
  idxScan: number | null;
  liveRows: number;
  deadRows: number;
  lastVacuum: Date | null;
  lastVacuumAuto: boolean;
  lastAnalyze: Date | null;
  lastAnalyzeAuto: boolean;
};

export type DeadTupleTable = { name: string; liveRows: number; deadRows: number };
export type UnusedIndex = { name: string; table: string; bytes: number };

export type TempSpiller = {
  queryid: string;
  label: string | null;
  calls: number;
  tempBlocksWritten: number;
  tempBlocksRead: number;
  // Whitespace collapsed, cut to DB_HEALTH_STATEMENT_CHARS, literals redacted.
  text: string;
};

export type Connections = {
  max: number;
  total: number;
  byState: Record<string, number>;
  idleInTx: number;
  oldestIdleInTxSec: number | null;
  oldestActiveSec: number | null;
};

export type DbHealthSnapshot = {
  readAt: Date;
  dbBytes: number;
  tables: TableHealth[];
  deadTupleTables: DeadTupleTable[];
  unusedIndexes: UnusedIndex[];
  unusedIndexCount: number;
  unusedIndexBytes: number;
  tableCache: { hit: number; read: number };
  indexCache: { hit: number; read: number };
  temp: { files: number; bytes: number; statsReset: Date | null };
  statementsReset: Date | null;
  spillers: TempSpiller[];
  connections: Connections;
};

// The page read's row as Postgres sends it: per-table and per-index rows are
// positional arrays (no repeated keys on the wire), timestamps are epoch seconds.
export type RawTableRow = [
  name: string,
  total: number,
  heap: number,
  toast: number,
  index: number,
  reltuples: number,
  seqScan: number | null,
  idxScan: number | null,
  live: number,
  dead: number,
  lastVacuumEpoch: number | null,
  lastVacuumAuto: boolean,
  lastAnalyzeEpoch: number | null,
  lastAnalyzeAuto: boolean,
];
export type RawDeadTupleRow = [name: string, live: number, dead: number];
export type RawIndexRow = [name: string, table: string, bytes: number];
// fullText is sent only for a statement the daily snapshot hasn't labeled yet
// (no baseline, or a NULL label) that touches a public table: labelFor needs the
// whole text, and the labeled ones don't.
export type RawSpillerRow = [queryid: string, storedLabel: string | null, calls: number, written: number, read: number, text: string, fullText: string | null];

export type RawDbHealthRow = {
  dbBytes: number;
  tables: RawTableRow[] | null;
  deadTuples: RawDeadTupleRow[] | null;
  unusedIndexes: RawIndexRow[] | null;
  unusedIndexTotals: [count: number, bytes: number] | null;
  tableCache: [hit: number | null, read: number | null] | null;
  indexCache: [hit: number | null, read: number | null] | null;
  temp: [files: number, bytes: number, statsReset: string | null] | null;
  statementsReset: Date | string | null;
  spillers: RawSpillerRow[] | null;
  connections: {
    max: number;
    total: number;
    byState: Record<string, number> | null;
    idleInTx: number;
    oldestIdleInTxSec: number | null;
    oldestActiveSec: number | null;
  };
};

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const epoch = (s: number | null): Date | null => (s === null || s === undefined ? null : new Date(s * 1000));
const date = (v: Date | string | null | undefined): Date | null => (v ? new Date(v) : null);
const num = (v: number | null | undefined): number => Number(v ?? 0);

// A spiller's label: the one the daily snapshot stored on its baseline (the DB
// Monitor's labelFor, run over the full text), else labelFor on the full text
// when the read sent it, else none.
export function spillerLabel(storedLabel: string | null, fullText: string | null): string | null {
  if (storedLabel !== null) return isUnlabeledMark(storedLabel) ? null : storedLabel;
  return fullText ? labelFor(describeStatement(fullText)) : null;
}

export function parseDbHealthRow(raw: RawDbHealthRow, readAt: Date): DbHealthSnapshot {
  return {
    readAt,
    dbBytes: num(raw.dbBytes),
    tables: (raw.tables ?? []).map((t) => ({
      name: t[0],
      totalBytes: num(t[1]),
      heapBytes: num(t[2]),
      toastBytes: num(t[3]),
      indexBytes: num(t[4]),
      estRows: t[5] < 0 ? null : Math.round(t[5]),
      seqScan: num(t[6]),
      idxScan: t[7] === null ? null : num(t[7]),
      liveRows: num(t[8]),
      deadRows: num(t[9]),
      lastVacuum: epoch(t[10]),
      lastVacuumAuto: t[11],
      lastAnalyze: epoch(t[12]),
      lastAnalyzeAuto: t[13],
    })),
    deadTupleTables: (raw.deadTuples ?? []).map((d) => ({ name: d[0], liveRows: num(d[1]), deadRows: num(d[2]) })),
    unusedIndexes: (raw.unusedIndexes ?? []).map((i) => ({ name: i[0], table: i[1], bytes: num(i[2]) })),
    unusedIndexCount: num(raw.unusedIndexTotals?.[0]),
    unusedIndexBytes: num(raw.unusedIndexTotals?.[1]),
    tableCache: { hit: num(raw.tableCache?.[0]), read: num(raw.tableCache?.[1]) },
    indexCache: { hit: num(raw.indexCache?.[0]), read: num(raw.indexCache?.[1]) },
    temp: { files: num(raw.temp?.[0]), bytes: num(raw.temp?.[1]), statsReset: date(raw.temp?.[2]) },
    statementsReset: date(raw.statementsReset),
    spillers: (raw.spillers ?? []).map((s) => ({
      queryid: s[0],
      label: spillerLabel(s[1], s[6]),
      calls: num(s[2]),
      tempBlocksWritten: num(s[3]),
      tempBlocksRead: num(s[4]),
      text: redactLiterals(s[5]),
    })),
    connections: {
      max: num(raw.connections.max),
      total: num(raw.connections.total),
      byState: raw.connections.byState ?? {},
      idleInTx: num(raw.connections.idleInTx),
      oldestIdleInTxSec: raw.connections.oldestIdleInTxSec ?? null,
      oldestActiveSec: raw.connections.oldestActiveSec ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Red dot
// ---------------------------------------------------------------------------

// What the dot judges: the cached status statement's small json value
// (server/data/db-health.ts DB_HEALTH_STATUS_SQL), and the same fields off the page read.
export type DbHealthStatus = {
  maxConnections: number;
  connections: number;
  oldestIdleInTxSec: number | null;
  // Already cut in SQL to tables over DB_HEALTH_DEAD_TUPLE_MIN_ROWS live rows with
  // dead > DB_HEALTH_DEAD_TUPLE_MAX_SHARE x live; re-checked here.
  deadTupleTables: DeadTupleTable[];
};

export function statusFromSnapshot(s: DbHealthSnapshot): DbHealthStatus {
  return {
    maxConnections: s.connections.max,
    connections: s.connections.total,
    oldestIdleInTxSec: s.connections.oldestIdleInTxSec,
    deadTupleTables: s.deadTupleTables,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const age = (sec: number) => (sec < 60 ? `${Math.round(sec)}s` : formatDuration(sec * 1000));

export function isDeadTupleAlert(t: DeadTupleTable): boolean {
  return t.liveRows > DB_HEALTH_DEAD_TUPLE_MIN_ROWS && t.deadRows > DB_HEALTH_DEAD_TUPLE_MAX_SHARE * t.liveRows;
}

export function deadTupleReason(t: DeadTupleTable): string {
  return `${t.name}: ${formatNumber(t.deadRows)} dead tuples, ${pct(t.deadRows / t.liveRows)} of ${formatNumber(t.liveRows)} live rows (over ${pct(DB_HEALTH_DEAD_TUPLE_MAX_SHARE)})`;
}

// Every rule that fires, most urgent first.
export function dbHealthAlerts(s: DbHealthStatus): string[] {
  const out: string[] = [];
  if (s.oldestIdleInTxSec !== null && s.oldestIdleInTxSec > DB_HEALTH_IDLE_IN_TX_MAX_SECONDS) {
    out.push(`A session has been idle in transaction for ${age(s.oldestIdleInTxSec)} (over ${age(DB_HEALTH_IDLE_IN_TX_MAX_SECONDS)})`);
  }
  if (s.maxConnections > 0 && s.connections > DB_HEALTH_CONNECTIONS_MAX_SHARE * s.maxConnections) {
    out.push(`${s.connections} of ${s.maxConnections} connections in use (${pct(s.connections / s.maxConnections)}, over ${pct(DB_HEALTH_CONNECTIONS_MAX_SHARE)})`);
  }
  for (const t of s.deadTupleTables) if (isDeadTupleAlert(t)) out.push(deadTupleReason(t));
  return out;
}

// The tab's dot: the first reason, plus how many more.
export function dbHealthDotAlert(s: DbHealthStatus): string | null {
  const alerts = dbHealthAlerts(s);
  if (alerts.length === 0) return null;
  return alerts.length === 1 ? alerts[0] : `${alerts[0]} (+${alerts.length - 1} more)`;
}

// ---------------------------------------------------------------------------
// Formatting (page + report)
// ---------------------------------------------------------------------------

export function hitRatio(c: { hit: number; read: number }): number | null {
  const total = c.hit + c.read;
  return total > 0 ? c.hit / total : null;
}

export function formatRatio(r: number | null): string {
  return r === null ? "n/a" : `${(r * 100).toFixed(2)}%`;
}

export function formatUtc(d: Date | null): string {
  return d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "never";
}

export function formatAge(sec: number | null): string {
  return sec === null ? "none" : age(sec);
}

// "2026-12-01 08:15 UTC (auto)", or "never".
export function formatMaintenance(d: Date | null, auto: boolean): string {
  return d ? `${formatUtc(d)}${auto ? " (auto)" : " (manual)"}` : "never";
}

// pg_stat_statements temp blocks are BLCKSZ (8 KB) each.
export const TEMP_BLOCK_BYTES = 8192;

// ---------------------------------------------------------------------------
// Copy for Claude
// ---------------------------------------------------------------------------

export function formatDbHealthReport(s: DbHealthSnapshot, opts: { deployedSha?: string | null } = {}): string {
  const alerts = dbHealthAlerts(statusFromSnapshot(s));
  const c = s.connections;
  const tableItem = (t: TableHealth): ReportItem => ({
    title: `${t.name} - total ${formatBytes(t.totalBytes)} (heap ${formatBytes(t.heapBytes)}, TOAST ${formatBytes(t.toastBytes)}, indexes ${formatBytes(t.indexBytes)})`,
    flags: isDeadTupleAlert({ name: t.name, liveRows: t.liveRows, deadRows: t.deadRows }) ? [deadTupleReason(t)] : [],
    lines: [
      `est rows ${t.estRows === null ? "unknown (never analyzed)" : formatNumber(t.estRows)}, live ${formatNumber(t.liveRows)}, dead ${formatNumber(t.deadRows)}`,
      `seq scans ${formatNumber(t.seqScan)}, index scans ${t.idxScan === null ? "n/a (no indexes)" : formatNumber(t.idxScan)}`,
      `last vacuum ${formatMaintenance(t.lastVacuum, t.lastVacuumAuto)}, last analyze ${formatMaintenance(t.lastAnalyze, t.lastAnalyzeAuto)}`,
    ],
  });

  return formatAdminReport({
    title: "DB Health report - catalog sizes, table/index stats, cache, temp and connections (read-only)",
    header: [
      `Read at: ${s.readAt.toISOString().slice(0, 19).replace("T", " ")} UTC`,
      `Deployed commit: ${opts.deployedSha || "unknown (VERCEL_GIT_COMMIT_SHA not set)"}`,
      `Database size: ${formatBytes(s.dbBytes)}`,
      `Database stats since: ${formatUtc(s.temp.statsReset)}; pg_stat_statements since: ${formatUtc(s.statementsReset)}`,
      `Alerts: ${alerts.length === 0 ? "none" : alerts.length}`,
    ],
    sections: [
      { heading: "Alerts", items: alerts.map((a) => ({ title: a, flags: ["turns the DB Health dot red"] })), empty: "none" },
      { heading: `Top ${s.tables.length} tables by total size`, items: s.tables.map(tableItem), empty: "(no tables)" },
      {
        heading: `Tables over ${formatNumber(DB_HEALTH_DEAD_TUPLE_MIN_ROWS)} live rows with dead tuples over ${pct(DB_HEALTH_DEAD_TUPLE_MAX_SHARE)}`,
        items: s.deadTupleTables.map((t) => ({ title: deadTupleReason(t), flags: isDeadTupleAlert(t) ? ["dead tuples over threshold"] : [] })),
        empty: "none",
      },
      {
        heading: `Unused non-unique indexes (idx_scan = 0 since ${formatUtc(s.temp.statsReset)}): ${formatNumber(s.unusedIndexCount)}, ${formatBytes(s.unusedIndexBytes)} in all; largest ${s.unusedIndexes.length}`,
        items: s.unusedIndexes.map((i) => ({ title: `${i.name} on ${i.table} - ${formatBytes(i.bytes)}` })),
        empty: "none",
      },
      {
        heading: "Cache hit ratio",
        items: [
          { title: `tables ${formatRatio(hitRatio(s.tableCache))}`, lines: [`${formatNumber(s.tableCache.hit)} hits, ${formatNumber(s.tableCache.read)} reads`] },
          { title: `indexes ${formatRatio(hitRatio(s.indexCache))}`, lines: [`${formatNumber(s.indexCache.hit)} hits, ${formatNumber(s.indexCache.read)} reads`] },
        ],
      },
      {
        heading: `Temp usage since ${formatUtc(s.temp.statsReset)}: ${formatNumber(s.temp.files)} temp files, ${formatBytes(s.temp.bytes)}. Top ${s.spillers.length} pg_stat_statements temp spillers`,
        items: s.spillers.map((sp) => ({
          title: `${sp.label ?? "Unlabeled"} - queryid ${sp.queryid}, calls ${formatNumber(sp.calls)}, temp blocks written ${formatNumber(sp.tempBlocksWritten)} (~${formatBytes(sp.tempBlocksWritten * TEMP_BLOCK_BYTES)}), read ${formatNumber(sp.tempBlocksRead)}`,
          lines: [sp.text],
        })),
        empty: "none",
      },
      {
        heading: "Connections",
        items: [
          {
            title: `${c.total} of ${c.max} max_connections in use (${c.max > 0 ? pct(c.total / c.max) : "n/a"})`,
            lines: [
              `by state: ${Object.entries(c.byState).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
              `idle in transaction: ${c.idleInTx}, oldest ${formatAge(c.oldestIdleInTxSec)}`,
              `oldest running query: ${formatAge(c.oldestActiveSec)}`,
            ],
          },
        ],
      },
    ],
  });
}
