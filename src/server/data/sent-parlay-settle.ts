// My Parlays' settle stamp and 24-hour Settled cleanup (SentParlay.settledAt).
//
// stampSettledParlays: every grade-picks run, ONE UPDATE stamps settledAt on each parlay that has become Settled by
// either path of lib/parlay/my-parlays.ts ticketState:
//   - its legs resolve it (resolveParlayStatus: a LOSS leg, or no leg pending - a leg not graded yet counts as pending)
//   - every leg's game started more than SETTLE_AFTER_MS (6 h) ago
// A leg's status is ticketState's: its pick's status when it takes its pick's grade (a pick, sent at the pick's own
// line), otherwise its own SentParlayLeg.status. Worked out in Postgres: nothing is read into the app, the statement
// returns a row count.
//
// settledAt = LEAST(now, last leg's start + 6 h): the moment the time path settles it, or now when its legs settled it
// first - so a backfilled or late-stamped parlay keeps its real settle time, never a later one.
//
// resolveSentParlayStatuses: every grade-picks run, ONE UPDATE writes SentParlay.status (and gradedAt) once the legs
// decide the parlay - resolveParlayStatus's rule (lib/parlay/parlay-status.ts): a LOSS leg -> LOSS; else, with no
// leg pending / not graded, any WIN -> WIN, all push / void -> PUSH. A leg's status is the same as the stamp's. Until
// now nothing wrote the column, so every parlay read PENDING in the database even after it lost (the app itself works
// out each parlay's state from its legs, so screens were right). Only PENDING rows are looked at; a parlay the clock
// settled with legs not graded stays PENDING here until its legs decide it.
//
// cleanupSettledParlays: in the 6 AM CT hour (the live-snapshot cleanup's hour, cleanupDue), deletes the parlays whose
// settledAt is more than 24 h old. Reads their ids first and deletes by id (the project's delete-by-id rule), then
// busts each owner's My Parlays cache (rows + Eligible picks unused share the tag).
import { Prisma } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { SETTLE_AFTER_MS } from "@/lib/parlay/my-parlays";
import { cleanupDue } from "@/server/data/live-snapshot-cron";

// Settled parlays are kept this long after they settle.
export const SETTLED_KEEP_MS = 24 * 3600_000;

const SETTLE_HOURS = SETTLE_AFTER_MS / 3600_000;

// A JS instant as the UTC wall time Prisma stores DateTime in (TIMESTAMP(3), no zone) - never the session's zone.
const utc = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

// The stamp, as one statement (exported for the statement test). The same predicate is in the backfill migration
// 20261202200000_add_sent_parlay_settled_at.
export function stampSettledSql(now: Date): Prisma.Sql {
  const at = utc(now);
  return Prisma.sql`
    UPDATE sent_parlays sp
    SET "settledAt" = LEAST(${at}, agg.last_game + make_interval(hours => ${SETTLE_HOURS}::int))
    FROM (
      SELECT l."sentParlayId" AS id,
             MAX(l."gameTime") AS last_game,
             BOOL_OR(eff.s = 'LOSS') AS has_loss,
             BOOL_OR(eff.s IN ('PENDING', 'NOT_GRADED')) AS has_open
      FROM sent_parlay_legs l
      JOIN sent_parlays o ON o.id = l."sentParlayId" AND o."settledAt" IS NULL
      LEFT JOIN picks p ON p.id = l."pickId"
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN l."pickId" IS NOT NULL AND NOT l."lineAdjusted" THEN COALESCE(p.status::text, 'NOT_GRADED')
          WHEN l.status = 'PENDING' THEN 'NOT_GRADED'
          ELSE l.status::text
        END AS s
      ) eff
      GROUP BY l."sentParlayId"
    ) agg
    WHERE sp.id = agg.id
      AND sp."settledAt" IS NULL
      AND (agg.has_loss OR NOT agg.has_open OR agg.last_game < ${at} - make_interval(hours => ${SETTLE_HOURS}::int))`;
}

// The status write, as one statement (exported for the statement test).
export function resolveStatusSql(now: Date): Prisma.Sql {
  const at = utc(now);
  return Prisma.sql`
    UPDATE sent_parlays sp
    SET status = agg.result::"PickStatus", "gradedAt" = ${at}
    FROM (
      SELECT l."sentParlayId" AS id,
             CASE
               WHEN BOOL_OR(eff.s = 'LOSS') THEN 'LOSS'
               WHEN BOOL_OR(eff.s NOT IN ('WIN', 'PUSH', 'CANCELLED')) THEN NULL
               WHEN BOOL_OR(eff.s = 'WIN') THEN 'WIN'
               ELSE 'PUSH'
             END AS result
      FROM sent_parlay_legs l
      JOIN sent_parlays o ON o.id = l."sentParlayId" AND o.status = 'PENDING'
      LEFT JOIN picks p ON p.id = l."pickId"
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN l."pickId" IS NOT NULL AND NOT l."lineAdjusted" THEN COALESCE(p.status::text, 'NOT_GRADED')
          WHEN l.status = 'PENDING' THEN 'NOT_GRADED'
          ELSE l.status::text
        END AS s
      ) eff
      GROUP BY l."sentParlayId"
    ) agg
    WHERE sp.id = agg.id
      AND sp.status = 'PENDING'
      AND agg.result IS NOT NULL`;
}

// Parlays whose status was written this run. Never throws into the cron: the caller logs a failure and carries on.
export async function resolveSentParlayStatuses(now: Date = new Date()): Promise<number> {
  return prisma.$executeRaw(resolveStatusSql(now));
}

// Parlays stamped this run. Never throws into the cron: the caller logs a failure and carries on.
export async function stampSettledParlays(now: Date = new Date()): Promise<number> {
  return prisma.$executeRaw(stampSettledSql(now));
}

// Deletes the parlays settled more than SETTLED_KEEP_MS ago. Rows deleted, or null outside the 6 AM CT hour.
export async function cleanupSettledParlays(now: Date = new Date()): Promise<number | null> {
  if (!cleanupDue(now)) return null;
  return deleteSettledBefore(new Date(now.getTime() - SETTLED_KEEP_MS));
}

export async function deleteSettledBefore(cutoff: Date): Promise<number> {
  const due = await prisma.sentParlay.findMany({ where: { settledAt: { lt: cutoff } }, select: { id: true, userId: true } });
  if (due.length === 0) return 0;
  const { count } = await prisma.sentParlay.deleteMany({ where: { id: { in: due.map((r) => r.id) } } });
  for (const userId of new Set(due.map((r) => r.userId))) revalidateTag(cacheKeys.myParlaysTag(userId));
  return count;
}
