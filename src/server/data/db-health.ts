import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  DB_HEALTH_DEAD_TUPLE_LIST_LIMIT,
  DB_HEALTH_DEAD_TUPLE_MAX_SHARE,
  DB_HEALTH_DEAD_TUPLE_MIN_ROWS,
  DB_HEALTH_STATEMENT_CHARS,
  DB_HEALTH_TEMP_SPILLER_LIMIT,
  DB_HEALTH_TOP_TABLES,
  DB_HEALTH_UNUSED_INDEX_LIMIT,
} from "@/lib/admin-thresholds";
import { parseDbHealthRow, type DbHealthSnapshot, type DbHealthStatus, type RawDbHealthRow } from "@/lib/db-health";

// Read side of the admin DB Health tab. Read-only catalog and statistics views:
// nothing here resets a counter (no pg_stat_reset, no pg_stat_statements_reset)
// or writes anything.
//
// Page: ONE statement per load, uncached, no polling (reload to refresh). Aggregates
// and small LIMITs only; per-table and per-index rows go out as positional arrays so
// key names aren't repeated. Statement text: each temp spiller's first
// DB_HEALTH_STATEMENT_CHARS characters (whitespace collapsed), plus its full text only
// when the daily snapshot hasn't labeled it yet and it touches a public table - labelFor
// needs the whole statement, and a stored label makes that unnecessary. ~3-5 KB once
// every spiller has a stored label (measured on prod, see the PR).
//
// Temp spill: the spillers are ranked from pg_stat_statements(false) (counters only); the
// text comes from pg_stat_statements(true), whose text tuplestore spills past work_mem, so
// the read runs under SET LOCAL work_mem = 32MB like the DB Monitor's (db-monitor.ts).
//
// Red dot: DB_HEALTH_STATUS_SQL, one small json value inside the ops console's shared,
// cached status statement (server/data/admin-status.ts). No statement text.

// Tables with enough rows to judge and too many dead tuples, as [name, live, dead]
// arrays, worst first. Shared by the page and the status statement.
function deadTupleTablesSql(limit: number): Prisma.Sql {
  return Prisma.sql`(
    SELECT json_agg(json_build_array(name, live, dead) ORDER BY dead DESC)
    FROM (
      SELECT CASE WHEN schemaname = 'public' THEN relname ELSE schemaname || '.' || relname END AS name,
        n_live_tup::float8 AS live, n_dead_tup::float8 AS dead
      FROM pg_stat_user_tables
      WHERE n_live_tup > ${DB_HEALTH_DEAD_TUPLE_MIN_ROWS}::int
        AND n_dead_tup > ${DB_HEALTH_DEAD_TUPLE_MAX_SHARE}::float8 * n_live_tup
      ORDER BY n_dead_tup DESC
      LIMIT ${limit}::int
    ) d
  )`;
}

// Client backends only (not autovacuum, walsender, background workers), across the
// cluster - max_connections is a cluster-wide limit.
const CLIENT_BACKENDS = Prisma.sql`(SELECT state, state_change, query_start, pid FROM pg_stat_activity WHERE backend_type = 'client backend')`;

// The red dot's inputs: 4 numbers plus at most 3 [name, live, dead] arrays (~100 B).
export const DB_HEALTH_STATUS_SQL = Prisma.sql`json_build_object(
  'maxConnections', current_setting('max_connections')::int,
  'connections', (SELECT count(*) FROM ${CLIENT_BACKENDS} c),
  'oldestIdleInTxSec', (SELECT extract(epoch FROM now() - min(state_change))::float8 FROM ${CLIENT_BACKENDS} c WHERE state LIKE 'idle in transaction%'),
  'deadTupleTables', ${deadTupleTablesSql(3)}
)`;

export type DbHealthStatusJson = {
  maxConnections: number;
  connections: number;
  oldestIdleInTxSec: number | null;
  deadTupleTables: [string, number, number][] | null;
};

export function parseDbHealthStatus(j: DbHealthStatusJson): DbHealthStatus {
  return {
    maxConnections: Number(j.maxConnections),
    connections: Number(j.connections),
    oldestIdleInTxSec: j.oldestIdleInTxSec ?? null,
    deadTupleTables: (j.deadTupleTables ?? []).map(([name, live, dead]) => ({ name, liveRows: Number(live), deadRows: Number(dead) })),
  };
}

export const DB_HEALTH_PAGE_SQL = Prisma.sql`
  WITH db AS (SELECT oid FROM pg_database WHERE datname = current_database()),
  tbl AS (
    SELECT t.relid,
      CASE WHEN t.schemaname = 'public' THEN t.relname ELSE t.schemaname || '.' || t.relname END AS name,
      pg_total_relation_size(t.relid) AS total,
      t.seq_scan, t.idx_scan, t.n_live_tup, t.n_dead_tup,
      t.last_vacuum, t.last_autovacuum, t.last_analyze, t.last_autoanalyze
    FROM pg_stat_user_tables t
    ORDER BY total DESC
    LIMIT ${DB_HEALTH_TOP_TABLES}::int
  ),
  -- The app's own schema only: Supabase's auth/storage indexes aren't ours to drop.
  unused AS (
    SELECT i.indexrelname AS name, i.relname AS tbl, pg_relation_size(i.indexrelid) AS bytes
    FROM pg_stat_user_indexes i
    JOIN pg_index x ON x.indexrelid = i.indexrelid
    WHERE i.schemaname = 'public' AND i.idx_scan = 0 AND NOT x.indisunique AND NOT x.indisprimary
  ),
  -- Public-table test: the DB Monitor's pattern (server/data/db-monitor.ts). Backslashes are
  -- doubled because Prisma.sql takes the template's cooked strings (a bare \\w would reach
  -- Postgres as w).
  re AS (
    SELECT '(^|[^.\\w"]|"?public"?\\.)"?(' || string_agg(tablename, '|') || ')"?($|[^\\w"])' AS pattern
    FROM pg_tables WHERE schemaname = 'public'
  ),
  spill AS (
    SELECT s.userid, s.dbid, s.queryid, s.toplevel, s.calls, s.temp_blks_written, s.temp_blks_read
    FROM extensions.pg_stat_statements(false) s, db
    WHERE s.dbid = db.oid AND s.temp_blks_written + s.temp_blks_read > 0
    ORDER BY s.temp_blks_written DESC, s.temp_blks_read DESC
    LIMIT ${DB_HEALTH_TEMP_SPILLER_LIMIT}::int
  ),
  spill_text AS (
    SELECT sp.*, b.label,
      left(regexp_replace(q.query, '\\s+', ' ', 'g'), ${DB_HEALTH_STATEMENT_CHARS}::int) AS short_text,
      CASE WHEN b.label IS NULL AND q.query ~ re.pattern THEN q.query END AS full_text
    FROM spill sp
    JOIN extensions.pg_stat_statements(true) q USING (userid, dbid, queryid, toplevel)
    CROSS JOIN re
    LEFT JOIN query_stat_baselines b ON b.queryid = sp.queryid::text
  ),
  conn AS ${CLIENT_BACKENDS}
  SELECT
    pg_database_size(current_database())::float8 AS "dbBytes",
    (SELECT json_agg(json_build_array(
        t.name, t.total, pg_relation_size(t.relid), coalesce(pg_total_relation_size(nullif(c.reltoastrelid, 0)), 0),
        pg_indexes_size(t.relid), round(c.reltuples), t.seq_scan, t.idx_scan, t.n_live_tup, t.n_dead_tup,
        round(extract(epoch FROM greatest(t.last_vacuum, t.last_autovacuum))),
        t.last_autovacuum IS NOT NULL AND (t.last_vacuum IS NULL OR t.last_autovacuum >= t.last_vacuum),
        round(extract(epoch FROM greatest(t.last_analyze, t.last_autoanalyze))),
        t.last_autoanalyze IS NOT NULL AND (t.last_analyze IS NULL OR t.last_autoanalyze >= t.last_analyze)
      ) ORDER BY t.total DESC)
      FROM tbl t JOIN pg_class c ON c.oid = t.relid) AS "tables",
    ${deadTupleTablesSql(DB_HEALTH_DEAD_TUPLE_LIST_LIMIT)} AS "deadTuples",
    (SELECT json_agg(json_build_array(name, tbl, bytes) ORDER BY bytes DESC)
      FROM (SELECT * FROM unused ORDER BY bytes DESC LIMIT ${DB_HEALTH_UNUSED_INDEX_LIMIT}::int) u) AS "unusedIndexes",
    (SELECT json_build_array(count(*), coalesce(sum(bytes), 0)) FROM unused) AS "unusedIndexTotals",
    (SELECT json_build_array(sum(heap_blks_hit), sum(heap_blks_read)) FROM pg_statio_user_tables) AS "tableCache",
    (SELECT json_build_array(sum(idx_blks_hit), sum(idx_blks_read)) FROM pg_statio_user_indexes) AS "indexCache",
    (SELECT json_build_array(temp_files, temp_bytes, stats_reset) FROM pg_stat_database WHERE datname = current_database()) AS "temp",
    (SELECT stats_reset FROM extensions.pg_stat_statements_info) AS "statementsReset",
    (SELECT json_agg(json_build_array(queryid::text, label, calls, temp_blks_written, temp_blks_read, short_text, full_text)
        ORDER BY temp_blks_written DESC, temp_blks_read DESC)
      FROM spill_text) AS "spillers",
    json_build_object(
      'max', current_setting('max_connections')::int,
      'total', (SELECT count(*) FROM conn),
      'byState', (SELECT json_object_agg(st, n) FROM (SELECT coalesce(state, 'unknown') AS st, count(*) AS n FROM conn GROUP BY 1) x),
      'idleInTx', (SELECT count(*) FROM conn WHERE state LIKE 'idle in transaction%'),
      'oldestIdleInTxSec', (SELECT round(extract(epoch FROM now() - min(state_change))) FROM conn WHERE state LIKE 'idle in transaction%'),
      'oldestActiveSec', (SELECT round(extract(epoch FROM now() - min(query_start))) FROM conn WHERE state = 'active' AND pid <> pg_backend_pid())
    ) AS "connections"
`;

export type DbHealthResult = { ok: true; snapshot: DbHealthSnapshot } | { ok: false; reason: string };

export async function loadDbHealthSnapshot(): Promise<DbHealthResult> {
  try {
    const [, rows] = await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL work_mem = '32MB'`,
      prisma.$queryRaw<RawDbHealthRow[]>(DB_HEALTH_PAGE_SQL),
    ]);
    return { ok: true, snapshot: parseDbHealthRow(rows[0], new Date()) };
  } catch (err) {
    // A database without pg_stat_statements or the grants (local dev, CI): say so on the page.
    return { ok: false, reason: (err instanceof Error ? err.message : String(err)).split("\n").filter(Boolean).pop() ?? "unknown error" };
  }
}
