import Link from "next/link";
import { requireAdminOpsPage } from "@/server/admin-gate";
import { loadDbMonitorSnapshot } from "@/server/data/db-monitor";
import { loadQueryStatTrend } from "@/server/data/query-stat-snapshots";
import { buildTrends, formatTrendReport } from "@/lib/query-stat-snapshots";
import { QueryTrendPanel } from "@/components/admin/query-trend-panel";
import {
  SCOPE_LABEL,
  SORT_LABEL,
  buildMonitorView,
  formatAvg,
  formatBytes,
  formatClaudeReport,
  formatDuration,
  formatMb,
  formatNumber,
  formatPct,
  formatScopeReport,
  parseMonitorSort,
  parseRowThreshold,
  type MonitorSort,
} from "@/lib/db-monitor";
import { ResetStatsButton } from "@/components/admin/db-monitor-controls";
import { CopyReportButton, ReportDetails } from "@/components/admin/report-controls";

// pg_stat_statements for runaway queries, admin-only (requireAdminOpsPage).
// One monitor statement per load (loadDbMonitorSnapshot), read fresh for each
// request - no cache, no polling; reload to refresh. The row threshold is a
// plain GET form like the skipped-lines date filter; ?sort=rows ranks by rows
// returned instead of estimated bytes (the default).
export default async function DbMonitorPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdminOpsPage();
  const threshold = parseRowThreshold(searchParams.threshold);
  const sort = parseMonitorSort(searchParams.sort);
  const result = await loadDbMonitorSnapshot(sort);

  if (!result.ok) {
    return (
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">DB Monitor</h1>
        <p className="text-sm text-muted-foreground">
          pg_stat_statements couldn&apos;t be read on this database: <span className="font-mono">{result.reason}</span>
        </p>
      </div>
    );
  }

  const view = buildMonitorView(result.snapshot, threshold, new Date(), sort);
  // The daily snapshot trend: a few hundred tiny rows at most, read after the live stats.
  const trendRows = await loadQueryStatTrend();
  const trends = buildTrends(trendRows ?? []);
  const report = formatClaudeReport(view, { deployedSha: process.env.VERCEL_GIT_COMMIT_SHA ?? null }) +"\n" + formatTrendReport(trends);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">DB Monitor</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Statements touching public tables, top {view.rows.length} by {SORT_LABEL[view.sort]}. Reload to refresh.
          </p>
          <SortToggle sort={view.sort} threshold={view.threshold} />
        </div>
        <div className="flex flex-wrap gap-2">
          <CopyReportButton report={report} />
          <ResetStatsButton />
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        <Stat label="Since last reset" value={view.sinceResetMs !== null ? formatDuration(view.sinceResetMs) : "unknown"} hint={view.statsReset ? view.statsReset.toISOString().slice(0, 16).replace("T", " ") + " UTC" : undefined} />
        <Stat label="Rows, all statements" value={formatNumber(view.totalRows)} hint={`${formatNumber(view.statementCount)} statements`} />
        <Stat label="Est. transfer, top list" value={"~" + formatMb(view.estBytesTop)} hint="Estimate: rows × measured row width (prod, 2026-12-01)" />
        <Stat label="Flagged" value={`${view.flaggedCount} of ${view.rows.length}`} hint={`Threshold ${formatNumber(view.threshold)} avg rows/call`} alert={view.flaggedCount > 0} />
      </dl>

      {view.dealloc > 0 && (
        <p className="text-sm text-[#B4470F] dark:text-[#F29A6B]">
          {formatNumber(view.dealloc)} statement entries were evicted since the reset, so these totals undercount.
        </p>
      )}

      <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
        <input type="hidden" name="sort" value={view.sort} />
        <label className="flex flex-col gap-1 text-muted-foreground">
          Flag above (avg rows/call)
          <input type="number" min={1} step={1} name="threshold" defaultValue={view.threshold} className="w-32 rounded-md border border-border bg-background px-2 py-1 text-foreground" />
        </label>
        <button type="submit" className="rounded-md border border-border bg-muted px-3 py-1 text-foreground hover:bg-muted/70">
          Apply
        </button>
      </form>

      {view.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No statements touching public tables recorded since the last reset.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Statement</th>
                <th className="py-2 pr-3 text-right font-medium">Calls</th>
                <th className="py-2 pr-3 text-right font-medium">Rows</th>
                <th className="py-2 pr-3 text-right font-medium">Avg rows</th>
                <th className="py-2 pr-3 text-right font-medium">Bytes/row</th>
                <th className="py-2 pr-3 text-right font-medium">Est. bytes</th>
                <th className="py-2 text-right font-medium">Exec ms</th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => (
                <tr key={r.queryid} className={`border-b border-border-subtle align-top ${r.flags.length ? "bg-[#FDECEC] dark:bg-[#DC2626]/15" : ""}`}>
                  <td className="py-2 pr-3">
                    <div className="font-medium text-foreground">{r.label ?? <span className="text-muted-foreground">Unlabeled</span>}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {SCOPE_LABEL[r.scope]}
                      {r.variants > 1 && ` · ${r.variants} IN-list variants grouped`}
                    </div>
                    {r.expected && <div className="mt-0.5 text-xs text-muted-foreground">{r.expected}</div>}
                    {r.wide.length > 0 && (
                      <div className="mt-0.5 text-xs font-medium text-[#B4470F] dark:text-[#F29A6B]">Wide column: {r.wide.join(", ")}</div>
                    )}
                    {r.flags.map((f) => (
                      <div key={f.code} className="mt-0.5 text-xs font-medium text-[#B91C1C] dark:text-[#F87171]">
                        {f.reason}
                      </div>
                    ))}
                    <pre className="mt-1 max-w-[60ch] whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground md:max-w-none">{r.text}</pre>
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatNumber(r.calls)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatNumber(r.rows)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatAvg(r.avgRows)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(r.rowBytes)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatBytes(r.estBytes)}</td>
                  <td className="py-2 text-right tabular-nums text-foreground">{formatNumber(r.totalExecMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">Fixed vs per-user</h2>
        <ul className="space-y-1 text-sm text-foreground">
          {formatScopeReport(view.scopes).map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>

      {view.topByExec.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold text-foreground">Top {view.topByExec.length} by total execution time</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Statement</th>
                  <th className="py-2 pr-3 text-right font-medium">Exec ms</th>
                  <th className="py-2 pr-3 text-right font-medium">Share</th>
                  <th className="py-2 pr-3 text-right font-medium">Calls</th>
                  <th className="py-2 pr-3 text-right font-medium">ms/call</th>
                  <th className="py-2 text-right font-medium">Est. bytes</th>
                </tr>
              </thead>
              <tbody>
                {view.topByExec.map((r) => (
                  <tr key={r.queryid} className="border-b border-border-subtle">
                    <td className="py-2 pr-3 text-foreground">{r.label ?? <span className="text-muted-foreground">Unlabeled</span>}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatNumber(r.totalExecMs)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{view.execAll ? formatPct(r.totalExecMs / view.execAll) : "–"}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatNumber(r.calls)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-foreground">{formatAvg(r.calls > 0 ? r.totalExecMs / r.calls : 0)}</td>
                    <td className="py-2 text-right tabular-nums text-foreground">{formatBytes(r.estBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <QueryTrendPanel trends={trends} unavailable={trendRows === null} />

      <ReportDetails report={report} />
    </div>
  );
}

// Two links, not a client control: the page is a plain server render read fresh per request.
function SortToggle({ sort, threshold }: { sort: MonitorSort; threshold: number }) {
  const option = (value: MonitorSort, text: string) =>
    sort === value ? (
      <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-medium text-foreground" aria-current="true">
        {text}
      </span>
    ) : (
      <Link href={`/admin/db-monitor?sort=${value}&threshold=${threshold}`} className="rounded-md border border-border-subtle px-2 py-0.5 text-muted-foreground hover:text-foreground">
        {text}
      </Link>
    );
  return (
    <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
      Rank by {option("bytes", "Est. bytes")} {option("rows", "Rows")}
    </div>
  );
}

function Stat({ label, value, hint, alert = false }: { label: string; value: string; hint?: string; alert?: boolean }) {
  return (
    <div className="rounded-lg border border-border-subtle p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-lg font-semibold tabular-nums ${alert ? "text-[#B91C1C] dark:text-[#F87171]" : "text-foreground"}`}>{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}
