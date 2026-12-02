import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import { ADMIN_STATUS_CACHE_SECONDS, DB_ROW_THRESHOLD_DEFAULT, IMPORT_WINDOW_HOURS } from "@/lib/admin-thresholds";
import { checkFailedAlert, rowThresholdDotAlert } from "@/lib/admin-status";
import { rowThresholdAlerts } from "@/lib/db-monitor";
import { CRON_JOBS, cronHealth, cronsAlert, type CronRunRow } from "@/lib/cron-runs";
import { loadRowThresholdCounters } from "@/server/data/db-monitor";
import { LATEST_CRON_RUNS_SQL } from "@/server/data/cron-runs";
import { oddsApiAlert, snapshotHealth, type LatestSnapshot, type LatestUsage } from "@/lib/odds-api-status";
import { LATEST_SNAPSHOTS_SQL, LATEST_USAGE_SQL, ODDS_SPORT_KEYS, parseLatestSnapshots, parseLatestUsage } from "@/server/data/odds-api-status";
import { gradingAlert } from "@/lib/grading-health";
import { gradingStatusSql, parseStuck } from "@/server/data/grading-health";
import { importsAlert } from "@/lib/import-health";
import { importsStatusSql } from "@/server/data/import-runs";
import type { AdminTabAlerts, AdminTabKey } from "@/lib/admin-tabs";
import { getFeedHealthSummary } from "@/server/data/feed-health";
import { dbHealthDotAlert } from "@/lib/db-health";
import { DB_HEALTH_STATUS_SQL, parseDbHealthStatus, type DbHealthStatusJson } from "@/server/data/db-health";

// The ops console's red dots, for the admin layout, cached for
// ADMIN_STATUS_CACHE_SECONDS in one entry shared by the admins - so a page
// load costs nothing on a hit. On a miss it costs TWO statements (plus Feed
// health's own, cached separately - getFeedHealthSummary):
//   1. the combined status statement below: one scalar subquery per tab
//      (each tab's PR adds its own), a few small rows in all - DB Health's is
//      catalog counters only (DB_HEALTH_STATUS_SQL, ~100 B);
//   2. the DB Monitor's counters-only read (loadRowThresholdCounters): no statement text,
//      a few rows - not the page's full pg_stat_statements read.
// The tab pages read their own data fresh, so a dot can trail its page by up
// to the cache TTL. A check that throws gets a dot saying so, and doesn't
// take the others down.

type StatusRow = {
  crons: (Omit<CronRunRow, "startedAt" | "endedAt"> & { startedAt: string; endedAt: string | null })[];
  oddsLatest: (Omit<LatestUsage, "pollTimestamp"> & { pollTimestamp: string }) | null;
  oddsSnapshots: (Omit<LatestSnapshot, "createdAt"> & { createdAt: string })[] | null;
  stuckCount: number;
  oldestStuck: Parameters<typeof parseStuck>[0] | null;
  imports: { failed: number; fallback: number };
  dbHealth: DbHealthStatusJson;
};

async function loadStatusRow(): Promise<StatusRow> {
  const now = new Date();
  const grading = gradingStatusSql(now);
  const [row] = await prisma.$queryRaw<StatusRow[]>(Prisma.sql`
    SELECT
      (SELECT coalesce(json_agg(c), '[]'::json) FROM (${LATEST_CRON_RUNS_SQL}) c) AS crons,
      (SELECT row_to_json(u) FROM (${LATEST_USAGE_SQL}) u) AS "oddsLatest",
      (SELECT json_agg(s) FROM (${LATEST_SNAPSHOTS_SQL}) s) AS "oddsSnapshots",
      ${grading.count} AS "stuckCount",
      ${grading.oldest} AS "oldestStuck",
      ${importsStatusSql(now)} AS imports,
      ${DB_HEALTH_STATUS_SQL} AS "dbHealth"
  `);
  return row;
}

type StatusCheck = { tab: AdminTabKey; run: (status: () => Promise<StatusRow>) => Promise<string | null> };

const CHECKS: StatusCheck[] = [
  {
    // Statements over the default row threshold, from counters and their snapshot labels
    // (a text-free aggregate; the page reads the texts). A database without
    // pg_stat_statements or the snapshot table throws, and the dot says so.
    tab: "db-monitor",
    run: async () => rowThresholdDotAlert(rowThresholdAlerts(await loadRowThresholdCounters(DB_ROW_THRESHOLD_DEFAULT), DB_ROW_THRESHOLD_DEFAULT)),
  },
  {
    // Idle-in-transaction age, connections vs max_connections, dead-tuple share on
    // tables over 10k live rows: catalog counters inside the combined status statement.
    tab: "db-health",
    run: async (status) => dbHealthDotAlert(parseDbHealthStatus((await status()).dbHealth)),
  },
  {
    tab: "crons",
    run: async (status) => {
      const { crons } = await status();
      const now = new Date();
      return cronsAlert(
        CRON_JOBS.map((job) => {
          const r = crons.find((c) => c.name === job.name);
          const latest = r ? { ...r, startedAt: new Date(r.startedAt), endedAt: r.endedAt ? new Date(r.endedAt) : null } : null;
          return cronHealth(job, latest, now);
        })
      );
    },
  },
  {
    // Credits on the newest usage row; today's snapshot per in-season sport.
    tab: "odds-api",
    run: async (status) => {
      const { oddsLatest, oddsSnapshots } = await status();
      const now = new Date();
      return oddsApiAlert(parseLatestUsage(oddsLatest), snapshotHealth(ODDS_SPORT_KEYS, parseLatestSnapshots(oddsSnapshots), now), now);
    },
  },
  {
    // Leagues in ⚠ Check feed: its own small aggregate statement, cached
    // separately (the header badge reads the same entry).
    tab: "feed-health",
    run: async () => {
      const s = await getFeedHealthSummary();
      return s.checkCount ? `${s.leagues.join(", ")}: check feed - ${s.firstReason}` : null;
    },
  },
  {
    // Stuck-pending count plus the oldest one, for the reason.
    tab: "grading",
    run: async (status) => {
      const { stuckCount, oldestStuck } = await status();
      return gradingAlert(stuckCount, oldestStuck ? parseStuck(oldestStuck) : null, new Date());
    },
  },
  {
    // Alerting skipped lines and no-matched-game picks in the window.
    tab: "imports",
    run: async (status) => importsAlert((await status()).imports, IMPORT_WINDOW_HOURS),
  },
];

export async function loadAdminStatus(): Promise<AdminTabAlerts> {
  let statusRow: Promise<StatusRow> | null = null;
  const status = () => (statusRow ??= loadStatusRow());
  const results = await Promise.all(
    CHECKS.map(async (c) => {
      try {
        return [c.tab, await c.run(status)] as const;
      } catch (err) {
        return [c.tab, checkFailedAlert(err)] as const;
      }
    })
  );
  const alerts: AdminTabAlerts = {};
  for (const [tab, reason] of results) if (reason) alerts[tab] = reason;
  return alerts;
}

export function getAdminStatus(): Promise<AdminTabAlerts> {
  return cachedByTag(cacheKeys.adminStatus(), ADMIN_STATUS_CACHE_SECONDS, loadAdminStatus);
}
