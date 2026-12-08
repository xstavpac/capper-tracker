// live_snapshots reads: the Live line of the /picks Momentum card and the Live tab's Picks Pulse
// (today's slate), and the multi-day chart's range read (up to 3 slates). Rows are written only by
// the live-snapshots cron (server/data/live-snapshot-cron.ts); the browser writes nothing.
//
// Egress: both reads resolve the app user from the session's Supabase id inside the SQL
// (users."supabaseId" is unique), so neither costs a separate users read, and both go through the
// (userId, slateDate, ts) index. The today read returns four numbers per row (ts in epoch ms,
// netCents, a 0/1 "something is winning, losing or tied" flag, graded picks); the range read has the
// slate day and a final flag instead of graded - never the six counts or bySport.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SNAPSHOT_SOURCE } from "@/lib/live-points";
import type { SlateRows } from "@/server/live-snapshots-response";

// Rows for (session user, slate) newer than `sinceMs` (all of them when null), oldest first,
// as [ts epoch ms, netCents, anything winning / losing / tied (1 | 0), graded picks].
export async function readLiveSnapshotRows(supabaseId: string, dayKey: string, sinceMs: number | null): Promise<[number, number, number, number][]> {
  const since = sinceMs === null ? Prisma.empty : Prisma.sql`AND s.ts > to_timestamp(${sinceMs}::float8 / 1000) AT TIME ZONE 'UTC'`;
  const rows = await prisma.$queryRaw<{ t: number; c: number; o: number; g: number }[]>`
    SELECT floor(extract(epoch FROM s.ts) * 1000)::float8 AS t, s."netCents" AS c,
      (s.winning + s.losing + s.tied > 0)::int AS o, s.graded AS g
    FROM live_snapshots s
    JOIN users u ON u.id = s."userId"
    WHERE u."supabaseId" = ${supabaseId} AND s."slateDate" = ${dayKey}::date ${since}
    ORDER BY s.ts`;
  return rows.map((r) => [Number(r.t), Number(r.c), Number(r.o), Number(r.g)]);
}

// Every row of the session user's slates `fromKey`..`toKey` (inclusive; the caller caps the span),
// grouped by slate, oldest first. A slate's `finalAt` is its final row's ts (source 4), else null.
export async function readLiveSnapshotRange(supabaseId: string, fromKey: string, toKey: string): Promise<SlateRows[]> {
  const rows = await prisma.$queryRaw<{ d: string; t: number; c: number; o: number; f: boolean }[]>`
    SELECT to_char(s."slateDate", 'YYYY-MM-DD') AS d, floor(extract(epoch FROM s.ts) * 1000)::float8 AS t, s."netCents" AS c,
      (s.winning + s.losing + s.tied > 0)::int AS o, (s.source = ${SNAPSHOT_SOURCE.final}) AS f
    FROM live_snapshots s
    JOIN users u ON u.id = s."userId"
    WHERE u."supabaseId" = ${supabaseId} AND s."slateDate" >= ${fromKey}::date AND s."slateDate" <= ${toKey}::date
    ORDER BY s."slateDate", s.ts`;
  const out: SlateRows[] = [];
  for (const r of rows) {
    let slate = out[out.length - 1];
    if (!slate || slate.day !== r.d) out.push((slate = { day: r.d, finalAt: null, rows: [] }));
    const t = Number(r.t);
    slate.rows.push([t, Number(r.c), Number(r.o)]);
    if (r.f) slate.finalAt = t;
  }
  return out;
}
