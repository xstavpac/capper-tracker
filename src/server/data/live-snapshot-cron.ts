// The grade-picks cron's live snapshots (live_snapshots, source 1): on EVERY run,
// one row per user with a live pick on today's slate, valued exactly as the
// /picks page's Live mode values it (lib/live-snapshot-value.ts). And, at the
// 6 AM America/Chicago runs, the cleanup that keeps the last 30 days of slates (RETENTION_DAYS).
//
// What the run already holds (no read): each sport's whole score feed
// (persistFinalScores' loadedGames) and its due pending picks with units / odds
// (readDuePendingPicks, DUE_PENDING_PICK_SELECT - the only grading read that carries
// them), plus the ids the run graded.
//
// Added statements per run, only when some user has a live pick:
//   1. readSlateTotals: ONE aggregate row per such user (graded totals + pending counts).
//   2. readRetryWaitingPicks: only when (1) reports a pick waiting on a grading
//      retry - those picks alone, narrow columns, bounded by user + slate window.
//   3. insertCronSnapshots: ONE multi-row INSERT, no RETURNING.
// A user is skipped (and logged) when a sport of theirs hit the 500-pick read cap,
// or when the rows held don't add up to the pending count in (1).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { addDaysToDateKey, easternDateRange, easternDefaultDayKey } from "@/lib/dates";
import { MAX_GAME_TIME_DRIFT_MS } from "@/lib/game-time-drift";
import { isActiveRow, type LivePortfolioRow, type ScoresBySport } from "@/lib/live-portfolio";
import { cronSnapshotPortfolio, rowsAreComplete, type SlateTotals } from "@/lib/live-snapshot-value";
import { toLivePortfolioRows } from "@/server/data/live-portfolio-rows";
import { toClientScores, type ScoreGame } from "@/server/data/odds";
import { WIN_UNITS } from "@/server/data/capper-list-aggregates";
import { DUE_PENDING_PICK_SELECT, type DuePendingPick } from "@/server/data/grading";

export const CRON_SNAPSHOT_SOURCE = 1;

// One sport's part of a grade-picks run.
export type SportSnapshotInput = {
  sportKey: string;
  sportName: string;
  sportId: string | null;
  // The sport's score feed as persistFinalScores read it.
  games: ScoreGame[];
  // readDuePendingPicks' rows (read before grading) and the ids grading then moved out of PENDING.
  duePending: DuePendingPick[];
  gradedIds: string[];
  // The due read hit MAX_PICKS_PER_RUN (remaining > 0): some pending picks weren't read.
  capped: boolean;
};

export type CronSnapshotRow = {
  userId: string;
  netCents: number;
  winning: number;
  losing: number;
  tied: number;
  pending: number;
  awaitingGrade: number;
  graded: number;
};

export type CronSnapshotSummary = {
  slateDate: string;
  liveUsers: number;
  written: number;
  skippedCapped: string[];
  skippedMismatch: { userId: string; held: number; expected: number }[];
  retryRead: number;
};

type Held = { rows: LivePortfolioRow[]; live: boolean; capped: boolean };

const toRow = (p: DuePendingPick, sportName: string): LivePortfolioRow =>
  toLivePortfolioRows([{ ...p, status: "PENDING", sport: { name: sportName } }])[0];

// Today's slate picks the run holds, per user (pure). A pick graded this run still
// marks its user live (its game was in play this run) but is no longer a pending row:
// the aggregate counts it as graded.
export function heldBySlateUser(sports: SportSnapshotInput[], start: Date, end: Date, now: Date): Map<string, Held> {
  const byUser = new Map<string, Held>();
  for (const s of sports) {
    const graded = new Set(s.gradedIds);
    for (const p of s.duePending) {
      if (p.gameTime < start || p.gameTime >= end) continue;
      let u = byUser.get(p.userId);
      if (!u) byUser.set(p.userId, (u = { rows: [], live: false, capped: false }));
      const row = toRow(p, s.sportName);
      if (isActiveRow(row, now)) u.live = true;
      if (s.capped) u.capped = true;
      if (!graded.has(p.id)) u.rows.push(row);
    }
  }
  return byUser;
}

// 1. One row per user: graded totals (each WIN rounded to the cent like toLivePortfolioRows:
//    floor(x * 100 + 0.5) on the same IEEE double WIN_UNITS gives) and the pending counts.
async function readSlateTotals(userIds: string[], start: Date, end: Date, dueEnd: Date, now: Date, feedSportIds: string[]): Promise<Map<string, SlateTotals>> {
  const rows = await prisma.$queryRaw<(SlateTotals & { userId: string })[]>`
    SELECT p."userId" AS "userId",
      (count(*) FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')))::int AS settled,
      COALESCE(sum(floor(${WIN_UNITS} * 100 + 0.5)) FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS "winCents",
      COALESCE(sum(p.units) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS "lossUnits",
      COALESCE(sum(p.units) FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS "settledRisk",
      (count(*) FILTER (WHERE p.status = 'PENDING' AND p."gameTime" <= ${dueEnd}))::int AS "pendingDue",
      (count(*) FILTER (WHERE p.status = 'PENDING' AND p."gameTime" <= ${dueEnd} AND NOT (p."sportId" = ANY(${feedSportIds}::text[]))))::int AS "pendingOther",
      (count(*) FILTER (WHERE p.status = 'PENDING' AND p."gameTime" <= ${dueEnd} AND p."sportId" = ANY(${feedSportIds}::text[]) AND f."nextAttemptAt" > ${now}))::int AS "retryWaiting",
      (count(*) FILTER (WHERE p.status = 'PENDING' AND p."gameTime" > ${dueEnd}))::int AS "pendingLater"
    FROM picks p
    LEFT JOIN pick_grade_failures f ON f."pickId" = p.id
    WHERE p."userId" = ANY(${userIds}::text[])
      AND p."gameTime" >= ${start} AND p."gameTime" < ${end}
      AND p.status <> 'CANCELLED'
    GROUP BY p."userId"`;
  return new Map(rows.map(({ userId, ...t }) => [userId, t]));
}

// 2. Pending picks waiting on a grading retry (gradeCandidateWhere skips them), not already
//    held (a pick this run just backed off is), for the users whose totals report one.
async function readRetryWaitingPicks(userIds: string[], start: Date, dueEnd: Date, now: Date, feedSportIds: string[], heldIds: string[]) {
  return prisma.pick.findMany({
    where: {
      userId: { in: userIds },
      status: "PENDING",
      sportId: { in: feedSportIds },
      gameTime: { gte: start, lte: dueEnd },
      gradeFailure: { is: { nextAttemptAt: { gt: now } } },
      ...(heldIds.length > 0 ? { id: { notIn: heldIds } } : {}),
    },
    select: { ...DUE_PENDING_PICK_SELECT, sportId: true },
  });
}

// 3. One INSERT for every user, stamped with the server's clock. No RETURNING.
async function insertCronSnapshots(slateDate: string, rows: CronSnapshotRow[]): Promise<void> {
  if (rows.length === 0) return;
  const col = <K extends keyof CronSnapshotRow>(k: K) => rows.map((r) => r[k]);
  await prisma.$executeRaw`
    INSERT INTO live_snapshots ("userId", "slateDate", ts, "netCents", winning, losing, tied, pending, "awaitingGrade", graded, source)
    SELECT u, ${slateDate}::date, (now() AT TIME ZONE 'UTC')::timestamp(3), n, w, l, t, p, a, g, ${CRON_SNAPSHOT_SOURCE}::smallint
    FROM unnest(${col("userId")}::text[], ${col("netCents")}::int[], ${col("winning")}::smallint[], ${col("losing")}::smallint[],
      ${col("tied")}::smallint[], ${col("pending")}::smallint[], ${col("awaitingGrade")}::smallint[], ${col("graded")}::smallint[])
      AS x(u, n, w, l, t, p, a, g)`;
}

export async function writeCronLiveSnapshots(sports: SportSnapshotInput[], now: Date): Promise<CronSnapshotSummary> {
  const slateDate = easternDefaultDayKey(now);
  const { start, end } = easternDateRange(slateDate, slateDate);
  const dueEnd = new Date(now.getTime() + MAX_GAME_TIME_DRIFT_MS);
  const summary: CronSnapshotSummary = { slateDate, liveUsers: 0, written: 0, skippedCapped: [], skippedMismatch: [], retryRead: 0 };

  const held = heldBySlateUser(sports, start, end, now);
  const candidates: string[] = [];
  for (const [userId, h] of Array.from(held.entries())) {
    if (!h.live) continue;
    summary.liveUsers++;
    if (h.capped) summary.skippedCapped.push(userId);
    else candidates.push(userId);
  }
  if (candidates.length === 0) return summary;

  // The browser's scores (toClientScores), so feed matching sees the same games.
  const scores: ScoresBySport = {};
  for (const s of sports) scores[s.sportKey] = toClientScores(s.games);
  const feedSportIds = sports.map((s) => s.sportId).filter((id): id is string => id !== null);
  const sportById = new Map(sports.filter((s) => s.sportId !== null).map((s) => [s.sportId as string, s.sportName]));

  const totals = await readSlateTotals(candidates, start, end, dueEnd, now, feedSportIds);

  const retryUsers = candidates.filter((u) => (totals.get(u)?.retryWaiting ?? 0) > 0);
  if (retryUsers.length > 0) {
    const heldIds = retryUsers.flatMap((u) => held.get(u)?.rows.map((r) => r.id) ?? []);
    const retry = await readRetryWaitingPicks(retryUsers, start, new Date(Math.min(end.getTime() - 1, dueEnd.getTime())), now, feedSportIds, heldIds);
    summary.retryRead = retry.length;
    for (const { sportId, ...p } of retry) {
      const name = sportById.get(sportId);
      if (name) held.get(p.userId)?.rows.push(toRow(p, name));
    }
  }

  const out: CronSnapshotRow[] = [];
  for (const userId of candidates) {
    const t = totals.get(userId);
    const rows = held.get(userId)?.rows ?? [];
    if (!t || !rowsAreComplete(rows, t)) {
      summary.skippedMismatch.push({ userId, held: rows.length, expected: t ? t.pendingDue - t.pendingOther : -1 });
      continue;
    }
    const p = cronSnapshotPortfolio(rows, t, scores, now);
    out.push({
      userId,
      netCents: Math.round(p.netUnits * 100),
      winning: p.counts.winning,
      losing: p.counts.losing,
      tied: p.counts.tied,
      pending: p.counts.pending,
      awaitingGrade: p.counts.awaitingGrade,
      graded: p.counts.settled,
    });
  }
  await insertCronSnapshots(slateDate, out);
  summary.written = out.length;
  return summary;
}

// ---------------------------------------------------------------------------
// Cleanup

// The cleanup runs during the 6 AM America/Chicago hour (the 6:07 CT run - grade-picks fires at
// :07 / :22 / :37 / :52, vercel.json): its first run deletes,
// the rest of that hour's runs find nothing. By then the default /picks day has
// rolled over (4 AM ET); the cut is counted from that day, so a slate is never cut
// while its late West Coast and overtime games can still be running.
export const CLEANUP_HOUR_CHICAGO = 6;

export function chicagoHour(now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" }).formatToParts(now).find((p) => p.type === "hour")?.value
  );
}

export function cleanupDue(now: Date): boolean {
  return chicagoHour(now) === CLEANUP_HOUR_CHICAGO;
}

// Snapshot history is kept for this many slates before today's (2026-12-07: 30-day retention).
export const RETENTION_DAYS = 30;

// The oldest slate kept: today's default /picks day minus RETENTION_DAYS. Rows of an earlier slate are deleted.
export function cleanupCutoffDayKey(now: Date): string {
  return addDaysToDateKey(easternDefaultDayKey(now), -RETENTION_DAYS);
}

// Deletes every snapshot of a slate more than RETENTION_DAYS before today's. Rows deleted, or null when not due.
//
// APPROVED EXCEPTION to the project's delete-by-id rule (2026-12-01): live_snapshots is a
// throwaway, per-slate table, and reading every id first would cost a read per row. This
// date-scoped DELETE is allowed for THIS TABLE ONLY. Never copy it to another table.
export async function cleanupLiveSnapshots(now: Date): Promise<number | null> {
  if (!cleanupDue(now)) return null;
  const cutoff = cleanupCutoffDayKey(now);
  return prisma.$executeRaw(Prisma.sql`DELETE FROM live_snapshots WHERE "slateDate" < ${cutoff}::date`);
}
