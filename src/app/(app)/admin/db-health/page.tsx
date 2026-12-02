import { requireAdminOpsPage } from "@/server/admin-gate";
import { loadDbHealthSnapshot } from "@/server/data/db-health";
import {
  TEMP_BLOCK_BYTES,
  dbHealthAlerts,
  formatAge,
  formatDbHealthReport,
  formatMaintenance,
  formatRatio,
  formatUtc,
  hitRatio,
  isDeadTupleAlert,
  statusFromSnapshot,
} from "@/lib/db-health";
import { formatBytes, formatNumber } from "@/lib/db-monitor";
import { DB_HEALTH_CONNECTIONS_MAX_SHARE, DB_HEALTH_DEAD_TUPLE_MAX_SHARE, DB_HEALTH_DEAD_TUPLE_MIN_ROWS, DB_HEALTH_IDLE_IN_TX_MAX_SECONDS } from "@/lib/admin-thresholds";
import { CopyReportButton, ReportDetails } from "@/components/admin/report-controls";

// Database size, table and index stats, cache hit ratio, temp usage and connections,
// admin-only (requireAdminOpsPage). One read-only statement per load
// (loadDbHealthSnapshot), read fresh - no cache, no polling; reload to refresh.
export default async function DbHealthPage() {
  await requireAdminOpsPage();
  const result = await loadDbHealthSnapshot();

  if (!result.ok) {
    return (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">DB Health</h1>
        <p className="text-sm text-muted-foreground">
          The database statistics couldn&apos;t be read: <span className="font-mono">{result.reason}</span>
        </p>
      </div>
    );
  }

  const s = result.snapshot;
  const alerts = dbHealthAlerts(statusFromSnapshot(s));
  const report = formatDbHealthReport(s, { deployedSha: process.env.VERCEL_GIT_COMMIT_SHA ?? null });
  const c = s.connections;
  const pct = (x: number) => `${Math.round(x * 100)}%`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">DB Health</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Catalog sizes and statistics counters, read {formatUtc(s.readAt)}. Reload to refresh.
          </p>
        </div>
        <CopyReportButton report={report} />
      </div>

      {alerts.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-[#B91C1C]/40 bg-[#FDECEC] p-3 text-sm text-[#B91C1C] dark:bg-[#DC2626]/15 dark:text-[#F87171]">
          {alerts.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}

      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        <Stat label="Database size" value={formatBytes(s.dbBytes)} />
        <Stat label="Cache hit, tables" value={formatRatio(hitRatio(s.tableCache))} hint={`Indexes ${formatRatio(hitRatio(s.indexCache))}`} />
        <Stat
          label="Connections"
          value={`${c.total} / ${c.max}`}
          hint={`Red over ${pct(DB_HEALTH_CONNECTIONS_MAX_SHARE)}`}
          alert={c.max > 0 && c.total > DB_HEALTH_CONNECTIONS_MAX_SHARE * c.max}
        />
        <Stat label="Temp since stats reset" value={formatBytes(s.temp.bytes)} hint={`${formatNumber(s.temp.files)} files since ${formatUtc(s.temp.statsReset)}`} />
      </dl>

      <Section title={`Top ${s.tables.length} tables by total size`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Table</th>
                <th className="py-2 pr-3 text-right font-medium">Total</th>
                <th className="py-2 pr-3 text-right font-medium">Heap</th>
                <th className="py-2 pr-3 text-right font-medium">TOAST</th>
                <th className="py-2 pr-3 text-right font-medium">Indexes</th>
                <th className="py-2 pr-3 text-right font-medium">Est. rows</th>
                <th className="py-2 pr-3 text-right font-medium">Seq / idx scans</th>
                <th className="py-2 pr-3 text-right font-medium">Dead tuples</th>
                <th className="py-2 font-medium">Last vacuum / analyze</th>
              </tr>
            </thead>
            <tbody>
              {s.tables.map((t) => {
                const bad = isDeadTupleAlert({ name: t.name, liveRows: t.liveRows, deadRows: t.deadRows });
                return (
                  <tr key={t.name} className={`border-b border-border-subtle align-top ${bad ? "bg-[#FDECEC] dark:bg-[#DC2626]/15" : ""}`}>
                    <td className="py-2 pr-3 font-mono text-xs text-foreground">{t.name}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(t.totalBytes)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(t.heapBytes)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(t.toastBytes)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(t.indexBytes)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{t.estRows === null ? "-" : formatNumber(t.estRows)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">
                      {formatNumber(t.seqScan)} / {t.idxScan === null ? "-" : formatNumber(t.idxScan)}
                    </td>
                    <td className={`py-2 pr-3 text-right tabular-nums ${bad ? "font-medium text-[#B91C1C] dark:text-[#F87171]" : "text-foreground"}`}>
                      {formatNumber(t.deadRows)}
                    </td>
                    <td className="py-2 text-xs text-muted-foreground">
                      <div>{formatMaintenance(t.lastVacuum, t.lastVacuumAuto)}</div>
                      <div>{formatMaintenance(t.lastAnalyze, t.lastAnalyzeAuto)}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title={`Dead tuples over ${pct(DB_HEALTH_DEAD_TUPLE_MAX_SHARE)} of live rows (tables over ${formatNumber(DB_HEALTH_DEAD_TUPLE_MIN_ROWS)} rows)`}
      >
        {s.deadTupleTables.length === 0 ? (
          <Empty>None.</Empty>
        ) : (
          <ul className="space-y-1 text-sm">
            {s.deadTupleTables.map((t) => (
              <li key={t.name} className="text-[#B91C1C] dark:text-[#F87171]">
                <span className="font-mono">{t.name}</span>: {formatNumber(t.deadRows)} dead, {formatNumber(t.liveRows)} live ({pct(t.deadRows / t.liveRows)})
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={`Unused non-unique indexes: ${formatNumber(s.unusedIndexCount)}, ${formatBytes(s.unusedIndexBytes)} in all`}>
        <p className="mb-2 text-xs text-muted-foreground">idx_scan = 0 since {formatUtc(s.temp.statsReset)}. Largest {s.unusedIndexes.length} shown.</p>
        {s.unusedIndexes.length === 0 ? (
          <Empty>None.</Empty>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {s.unusedIndexes.map((i) => (
                <tr key={i.name} className="border-b border-border-subtle">
                  <td className="py-1.5 pr-3 font-mono text-xs text-foreground">{i.name}</td>
                  <td className="py-1.5 pr-3 text-muted-foreground">{i.table}</td>
                  <td className="py-1.5 text-right tabular-nums text-foreground">{formatBytes(i.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title={`Top ${s.spillers.length} temp spillers (pg_stat_statements since ${formatUtc(s.statementsReset)})`}>
        {s.spillers.length === 0 ? (
          <Empty>No statement has written temp blocks.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Statement</th>
                  <th className="py-2 pr-3 text-right font-medium">Calls</th>
                  <th className="py-2 pr-3 text-right font-medium">Temp written</th>
                  <th className="py-2 text-right font-medium">Temp read</th>
                </tr>
              </thead>
              <tbody>
                {s.spillers.map((sp, i) => (
                  <tr key={`${sp.queryid}-${i}`} className="border-b border-border-subtle align-top">
                    <td className="py-2 pr-3">
                      <div className="font-medium text-foreground">{sp.label ?? <span className="text-muted-foreground">Unlabeled</span>}</div>
                      <div className="text-xs text-muted-foreground">queryid {sp.queryid}</div>
                      <pre className="mt-1 max-w-[60ch] whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground md:max-w-none">{sp.text}</pre>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatNumber(sp.calls)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(sp.tempBlocksWritten * TEMP_BLOCK_BYTES)}</td>
                    <td className="py-2 text-right tabular-nums text-foreground">{formatBytes(sp.tempBlocksRead * TEMP_BLOCK_BYTES)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Connections">
        <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
          <Stat label="By state" value={Object.entries(c.byState).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "none"} small />
          <Stat
            label="Idle in transaction"
            value={String(c.idleInTx)}
            hint={`Oldest ${formatAge(c.oldestIdleInTxSec)}`}
            alert={c.oldestIdleInTxSec !== null && c.oldestIdleInTxSec > DB_HEALTH_IDLE_IN_TX_MAX_SECONDS}
          />
          <Stat label="Oldest running query" value={formatAge(c.oldestActiveSec)} />
          <Stat label="max_connections" value={String(c.max)} />
        </dl>
      </Section>

      <ReportDetails report={report} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function Stat({ label, value, hint, alert = false, small = false }: { label: string; value: string; hint?: string; alert?: boolean; small?: boolean }) {
  return (
    <div className="rounded-lg border border-border-subtle p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 ${small ? "text-sm" : "text-lg"} font-semibold tabular-nums ${alert ? "text-[#B91C1C] dark:text-[#F87171]" : "text-foreground"}`}>{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}
