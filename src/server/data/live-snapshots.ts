// live_snapshots: the /picks Momentum card's Live line, one row per moment per
// user, kept for 30 days (the grade-picks cron deletes slates older than that). The read
// below still serves only the current slate.
//
// Egress: both statements resolve the app user from the session's Supabase id
// inside the SQL (users."supabaseId" is unique), so neither costs a separate
// users read. The read returns two numbers per row (ts in epoch ms, netCents);
// the insert returns nothing (no RETURNING, $executeRaw).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { SnapshotWrite } from "@/server/live-snapshots-response";

// A timed row (source 2) is skipped when ANY row for the user's slate is newer
// than this; a final row (source 3) only when another final row is (several
// tabs, or one tab's debounced refresh, reporting the same final).
export const TIMED_GAP_SECONDS = 300;
export const FINAL_GAP_SECONDS = 30;

// Rows for (session user, slate) newer than `sinceMs` (all of them when null), oldest first,
// as [ts epoch ms, netCents].
export async function readLiveSnapshotRows(supabaseId: string, dayKey: string, sinceMs: number | null): Promise<[number, number][]> {
  const since = sinceMs === null ? Prisma.empty : Prisma.sql`AND s.ts > to_timestamp(${sinceMs}::float8 / 1000) AT TIME ZONE 'UTC'`;
  const rows = await prisma.$queryRaw<{ t: number; c: number }[]>`
    SELECT floor(extract(epoch FROM s.ts) * 1000)::float8 AS t, s."netCents" AS c
    FROM live_snapshots s
    JOIN users u ON u.id = s."userId"
    WHERE u."supabaseId" = ${supabaseId} AND s."slateDate" = ${dayKey}::date ${since}
    ORDER BY s.ts`;
  return rows.map((r) => [Number(r.t), Number(r.c)]);
}

// One row stamped with the server's clock, unless a recent row makes it redundant
// (see the gaps above). Returns how many rows were written (0 or 1).
export async function insertLiveSnapshot(supabaseId: string, w: SnapshotWrite): Promise<number> {
  const recent =
    w.source === 3
      ? Prisma.sql`s.ts > (now() AT TIME ZONE 'UTC') - make_interval(secs => ${FINAL_GAP_SECONDS}) AND s.source = 3`
      : Prisma.sql`s.ts > (now() AT TIME ZONE 'UTC') - make_interval(secs => ${TIMED_GAP_SECONDS})`;
  return prisma.$executeRaw`
    INSERT INTO live_snapshots ("userId", "slateDate", ts, "netCents", winning, losing, tied, pending, "awaitingGrade", graded, source)
    SELECT u.id, ${w.dayKey}::date, (now() AT TIME ZONE 'UTC')::timestamp(3), ${w.netCents}::int,
      ${w.counts.winning}::smallint, ${w.counts.losing}::smallint, ${w.counts.tied}::smallint,
      ${w.counts.pending}::smallint, ${w.counts.awaitingGrade}::smallint, ${w.counts.graded}::smallint, ${w.source}::smallint
    FROM users u
    WHERE u."supabaseId" = ${supabaseId}
      AND NOT EXISTS (
        SELECT 1 FROM live_snapshots s
        WHERE s."userId" = u.id AND s."slateDate" = ${w.dayKey}::date AND ${recent}
      )`;
}
