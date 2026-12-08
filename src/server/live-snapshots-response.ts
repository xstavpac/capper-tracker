// GET / POST /api/live/snapshots, with collaborators passed in so the auth gate
// and the parameter checks are tested without a database
// (live-snapshots-response-acceptance-test.ts).
//
//   GET ?day=YYYY-MM-DD[&since=<epoch ms>]  -> { rows: [[tsMs, netCents, on, graded], ...] }
//       Today's slate only (the existing Live line): a `day` that isn't the current default /picks
//       day (easternDefaultDayKey) reads nothing, so a page left open across the 4 AM ET rollover
//       can't mix two slates.
//   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD      -> { slates: [{ day, finalAt, rows: [[tsMs, netCents, on], ...] }] }
//       The multi-day chart: at most MAX_RANGE_SLATES slates (from..to inclusive), none after today.
//       Slates with no rows are left out.
//   POST                                    -> 410 Gone. The browser no longer writes snapshots: the
//       live-snapshots cron is the only writer (server/data/live-snapshot-cron.ts).
//
// The session is enough (no users read here); the SQL maps the Supabase id to the app user itself.
import { addDaysToDateKey } from "@/lib/dates";

import type { SnapshotRow } from "@/lib/live-points";

export type SlateRows = { day: string; finalAt: number | null; rows: SnapshotRow[] };

export type LiveSnapshotsDeps = {
  requireSession: () => Promise<{ id: string }>;
  currentDayKey: () => string;
  read: (supabaseId: string, dayKey: string, sinceMs: number | null) => Promise<SnapshotRow[]>;
  readRange: (supabaseId: string, fromKey: string, toKey: string) => Promise<SlateRows[]>;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Today and the 2 slates before it: what the 3-day chart shows.
export const MAX_RANGE_SLATES = 3;

// `since` is an epoch-ms number, or absent for the whole slate.
export function parseSince(value: string | null): number | null | undefined {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

// A real calendar date in YYYY-MM-DD (2026-02-30 is not).
function isDayKey(v: string | null): v is string {
  if (!v || !DAY.test(v)) return false;
  return addDaysToDateKey(v, 0) === v;
}

// from..to as a valid range of at most MAX_RANGE_SLATES slates ending no later than today, or null.
export function parseRange(from: string | null, to: string | null, today: string): { from: string; to: string } | null {
  if (!isDayKey(from) || !isDayKey(to)) return null;
  if (from > to || to > today) return null;
  if (addDaysToDateKey(from, MAX_RANGE_SLATES - 1) < to) return null;
  return { from, to };
}

async function sessionId(deps: LiveSnapshotsDeps): Promise<string | null> {
  try {
    return (await deps.requireSession()).id;
  } catch {
    return null;
  }
}

export async function liveSnapshotsGet(request: Request, deps: LiveSnapshotsDeps): Promise<Response> {
  const id = await sessionId(deps);
  if (!id) return new Response("Unauthorized", { status: 401 });
  const { searchParams } = new URL(request.url);
  if (searchParams.has("from") || searchParams.has("to")) {
    const range = parseRange(searchParams.get("from"), searchParams.get("to"), deps.currentDayKey());
    if (!range) return Response.json({ error: "bad request" }, { status: 400 });
    return Response.json({ slates: await deps.readRange(id, range.from, range.to) });
  }
  const day = searchParams.get("day");
  const since = parseSince(searchParams.get("since"));
  if (!day || !DAY.test(day) || since === undefined) return Response.json({ error: "bad request" }, { status: 400 });
  if (day !== deps.currentDayKey()) return Response.json({ rows: [] });
  return Response.json({ rows: await deps.read(id, day, since) });
}

// Retired 2026-12-07: nothing is read, nothing is written, the session isn't even checked.
export function liveSnapshotsPost(): Response {
  return Response.json({ error: "gone: live snapshots are written by the server" }, { status: 410 });
}
