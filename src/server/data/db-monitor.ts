import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_ROW_BYTES, TOP_STATEMENT_LIMIT, columnBytesForSql, type CounterRow, type MonitorSort, type RawSnapshot } from "@/lib/db-monitor";

// Read side of the admin DB Monitor. ONE statement per page load, uncached
// (the stats are the point - a cached copy would be someone else's minute),
// no polling. The interpretation (labels, flags, estimate) is all in
// src/lib/db-monitor.ts.
//
// Supabase installs pg_stat_statements in the `extensions` schema; the app's
// role (postgres, through the transaction pooler) has SELECT on the view and
// EXECUTE on the reset function (grants read from the 2026-09-15 prod dump).
//
// Scope:
//   - this database only (pg_stat_statements is cluster-wide);
//   - "touching public tables" = the text names a public table as a whole
//     word, bare or "public."-qualified, but not as another schema's
//     (auth.users / "auth"."users" are not public.users). One alternation
//     built from pg_tables, so one regex per statement;
//   - totals are over every statement in this database, the list over the
//     public-table ones.
//
// Ranking: the page lists the top TOP_STATEMENT_LIMIT by estimated bytes (or by rows). The
// exact estimate needs the label (lib/db-monitor.ts rowBytesFor), so SQL ranks first with
// the same measured column widths applied to the result list's "table"."column" names
// (a write counts 0, a statement with none of them DEFAULT_ROW_BYTES a row), and returns
// CANDIDATE_POOL statements; buildMonitorView re-ranks them exactly and keeps the top list.
// Returns at most CANDIDATE_POOL statement texts - a few KB each.
//
// Temp spill: pg_stat_statements(showtext => true) builds every statement's text into a
// tuplestore that spills to disk past work_mem (2 MB on prod; ~10 MB of temp written per
// read, 2026-12-01 EXPLAIN). SET LOCAL work_mem = 32MB for the one read keeps it in memory.
//
// Grouping (2026-12-07): Prisma sends `IN ($1,$2,...)` with one placeholder per value, so every list length is its own
// pg_stat_statements entry (and every later $n shifts). The read groups statements on their text with each IN-list of
// placeholders collapsed to `IN ($...)` and every `$n` to `$n` - so the variants of one statement are one row, counters
// summed, shown with the text and queryid of its biggest variant and a variant count. (On prod 2026-12-07: 312
// IN-list entries; the largest group, My Parlays' legs by ticket ids, was 24 entries.)
//
// The pool feeds three things: the top list (TOP_STATEMENT_LIMIT by bytes or rows), the FIXED / PER-USER breakdown
// (lib/db-monitor.ts classifyByScope), and the top-by-execution-time list - so it is the top CANDIDATE_POOL by the
// selected order PLUS the top EXEC_POOL by total execution time. Totals over ALL public-table statements come back too
// ("estAll", "rowsAll", "execAll"), so the breakdown can say how much of the whole the pool covers. activeUsers: the
// distinct users with a live_snapshots row (the 5-min cron writes one per user with a slate that day) since the stats
// reset's Eastern day - the denominator of "per-user bytes per active user".
export const CANDIDATE_POOL = 100;
export const EXEC_POOL = 15;

export type DbMonitorSnapshotResult = { ok: true; snapshot: RawSnapshot } | { ok: false; reason: string };

type Row = {
  statsReset: Date | null;
  dealloc: number | null;
  totalRows: number;
  statementCount: number;
  estAll: number;
  rowsAll: number;
  execAll: number;
  activeUsers: number;
  top: { queryid: string; query: string; calls: number; rows: number; totalExecMs: number; variants: number }[] | null;
};

// The monitor's one read. Prisma.sql takes the template's cooked strings, so every regex
// backslash is doubled here: a bare \w would reach Postgres as w, \s as s, \M as M (until
// this fix the write check never matched and no column width was ever applied).
// sql-regex-backslash-acceptance-test.ts checks the text actually sent.
export function dbMonitorSql(widths: string, sort: MonitorSort): Prisma.Sql {
  return Prisma.sql`
      WITH s0 AS (
        SELECT queryid, query, calls, rows, total_exec_time,
          regexp_replace(regexp_replace(query, 'IN \\((\\$\\d+(, ?)?)+\\)', 'IN ($...)', 'g'), '\\$\\d+', '$n', 'g') AS shape
        FROM extensions.pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      ),
      s AS (
        SELECT (array_agg(queryid ORDER BY rows DESC, queryid))[1] AS queryid,
          (array_agg(query ORDER BY rows DESC, queryid))[1] AS query,
          sum(calls) AS calls, sum(rows) AS rows, sum(total_exec_time) AS total_exec_time, count(*)::int AS variants
        FROM s0 GROUP BY shape
      ),
      re AS (
        SELECT '(^|[^.\\w"]|"?public"?\\.)"?(' || string_agg(tablename, '|') || ')"?($|[^\\w"])' AS pattern
        FROM pg_tables WHERE schemaname = 'public'
      ),
      w AS (SELECT key AS col, value::float8 AS bytes FROM jsonb_each_text(${widths}::jsonb)),
      ranked AS (
        SELECT s.*,
          CASE WHEN s.query ~* '^\\s*(INSERT|UPDATE|DELETE)\\M' THEN 0
               ELSE s.rows * coalesce((
                 SELECT sum(w.bytes)
                 FROM regexp_matches(replace(coalesce(substring(s.query from '^(.*?)\\sFROM\\s'), ''), '"public".', ''), '"(\\w+)"\\."(\\w+)"', 'g') AS m(a)
                 JOIN w ON w.col = m.a[1] || '.' || m.a[2]
               ), ${DEFAULT_ROW_BYTES})
          END AS est
        FROM s, re
        WHERE s.query ~ re.pattern
          -- The monitor's own bookkeeping (isMonitorSelfStatement, lib/db-monitor.ts) never
          -- takes a top-N slot.
          AND s.query NOT LIKE '%pg_stat_statements%'
          AND s.query NOT LIKE '%query_stat_baselines%'
          AND s.query NOT LIKE '%query_stat_daily%'
      ),
      top AS (
        (SELECT * FROM ranked
         ORDER BY CASE WHEN ${sort}::text = 'rows' THEN rows::float8 ELSE est END DESC, rows DESC
         LIMIT ${CANDIDATE_POOL})
        UNION
        (SELECT * FROM ranked ORDER BY total_exec_time DESC LIMIT ${EXEC_POOL})
      ),
      info AS (SELECT stats_reset, dealloc FROM extensions.pg_stat_statements_info)
      SELECT
        (SELECT stats_reset FROM info) AS "statsReset",
        (SELECT dealloc FROM info)::float8 AS "dealloc",
        (SELECT coalesce(sum(rows), 0) FROM s0)::float8 AS "totalRows",
        (SELECT count(*) FROM s0)::int AS "statementCount",
        (SELECT coalesce(sum(est), 0) FROM ranked)::float8 AS "estAll",
        (SELECT coalesce(sum(rows), 0) FROM ranked)::float8 AS "rowsAll",
        (SELECT coalesce(sum(total_exec_time), 0) FROM ranked)::float8 AS "execAll",
        (SELECT count(DISTINCT "userId") FROM live_snapshots
          WHERE "slateDate" >= coalesce(((SELECT stats_reset FROM info) AT TIME ZONE 'America/New_York')::date, current_date - 30))::int AS "activeUsers",
        (SELECT jsonb_agg(jsonb_build_object(
            'queryid', queryid::text,
            'query', query,
            'calls', calls::float8,
            'rows', rows::float8,
            'totalExecMs', round(total_exec_time::numeric, 1)::float8,
            'variants', variants
          ) ORDER BY rows DESC) FROM top) AS "top"
    `;
}

export async function loadDbMonitorSnapshot(sort: MonitorSort = "bytes"): Promise<DbMonitorSnapshotResult> {
  try {
    const [, rows] = await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL work_mem = '32MB'`,
      prisma.$queryRaw<Row[]>(dbMonitorSql(JSON.stringify(columnBytesForSql()), sort)),
    ]);
    const [row] = rows;
    return {
      ok: true,
      snapshot: {
        statsReset: row.statsReset,
        dealloc: row.dealloc ?? 0,
        totalRows: row.totalRows,
        statementCount: row.statementCount,
        estAll: row.estAll,
        rowsAll: row.rowsAll,
        execAll: row.execAll,
        activeUsers: row.activeUsers,
        top: row.top ?? [],
      },
    };
  } catch (err) {
    // A database without the extension (local dev, CI) or without the grant:
    // say so on the page instead of a 500.
    return { ok: false, reason: (err instanceof Error ? err.message : String(err)).split("\n").filter(Boolean).pop() ?? "unknown error" };
  }
}

// Every statement's counters, cluster-wide (the function's defaults: all
// users, all databases, all queries) - the same thing Supabase's own Query
// Performance "reset" does. Cast to text because the function returns void
// before extension 1.11 and the reset timestamp from 1.11 on.
export async function resetPgStatStatements(): Promise<void> {
  await prisma.$queryRaw`SELECT extensions.pg_stat_statements_reset()::text AS "resetAt"`;
}

// The ops console's red dot (server/data/admin-status.ts): counters only, no statement text
// (pg_stat_statements(false)), so no text tuplestore and no texts on the wire. Each statement
// over the row threshold comes back with the label the daily snapshot stored on its baseline
// (rowThresholdAlerts judges it); expected-heavy ceilings are all above the threshold, so the
// SQL cut never drops one that could flag. A statement newer than the last snapshot has no
// baseline yet and waits for the next run. A few rows at most.
export async function loadRowThresholdCounters(threshold: number): Promise<CounterRow[]> {
  return prisma.$queryRaw<CounterRow[]>(Prisma.sql`
    SELECT s.queryid::text AS queryid, b.label, s.calls::float8 AS calls, s.rows::float8 AS rows
    FROM extensions.pg_stat_statements(false) s
    JOIN query_stat_baselines b ON b.queryid = s.queryid::text
    WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND s.calls > 0
      AND s.rows > ${threshold}::float8 * s.calls
  `);
}
