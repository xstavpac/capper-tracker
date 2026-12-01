// GET / POST /api/live/snapshots, with collaborators passed in so the auth gate,
// the day check and the body validation are tested without a database
// (live-snapshots-response-acceptance-test.ts).
//
//   GET  ?day=YYYY-MM-DD[&since=<epoch ms>]  -> { rows: [[tsMs, netCents], ...] }
//   POST { day, source: 2|3, netCents, counts }  -> 204, nothing written back
//
// Only today's slate: a `day` that isn't the current default /picks day
// (easternDefaultDayKey) reads nothing and writes nothing, so a page left open
// across the 4 AM ET rollover can't mix two slates. The session is enough (no
// users read here); the SQL maps the Supabase id to the app user itself.

export type SnapshotCounts = { winning: number; losing: number; tied: number; pending: number; awaitingGrade: number; graded: number };
export type SnapshotWrite = { dayKey: string; source: 2 | 3; netCents: number; counts: SnapshotCounts };

export type LiveSnapshotsDeps = {
  requireSession: () => Promise<{ id: string }>;
  currentDayKey: () => string;
  read: (supabaseId: string, dayKey: string, sinceMs: number | null) => Promise<[number, number][]>;
  insert: (supabaseId: string, w: SnapshotWrite) => Promise<number>;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Far past any real slate (225 picks x 10u is 2,250u); keeps junk out of an int column.
const MAX_ABS_CENTS = 10_000_000;
const MAX_COUNT = 10_000;
const COUNT_KEYS: (keyof SnapshotCounts)[] = ["winning", "losing", "tied", "pending", "awaitingGrade", "graded"];

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

export function parseSnapshotWrite(body: unknown): SnapshotWrite | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.day !== "string" || !DAY.test(b.day)) return null;
  if (b.source !== 2 && b.source !== 3) return null;
  if (!isInt(b.netCents, -MAX_ABS_CENTS, MAX_ABS_CENTS)) return null;
  const c = b.counts as Record<string, unknown> | null | undefined;
  if (!c || typeof c !== "object") return null;
  const counts = {} as SnapshotCounts;
  for (const k of COUNT_KEYS) {
    if (!isInt(c[k], 0, MAX_COUNT)) return null;
    counts[k] = c[k] as number;
  }
  return { dayKey: b.day, source: b.source, netCents: b.netCents, counts };
}

// `since` is an epoch-ms number, or absent for the whole slate.
export function parseSince(value: string | null): number | null | undefined {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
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
  const day = searchParams.get("day");
  const since = parseSince(searchParams.get("since"));
  if (!day || !DAY.test(day) || since === undefined) return Response.json({ error: "bad request" }, { status: 400 });
  if (day !== deps.currentDayKey()) return Response.json({ rows: [] });
  return Response.json({ rows: await deps.read(id, day, since) });
}

export async function liveSnapshotsPost(request: Request, deps: LiveSnapshotsDeps): Promise<Response> {
  const id = await sessionId(deps);
  if (!id) return new Response("Unauthorized", { status: 401 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "bad request" }, { status: 400 });
  }
  const w = parseSnapshotWrite(body);
  if (!w) return Response.json({ error: "bad request" }, { status: 400 });
  if (w.dayKey === deps.currentDayKey()) await deps.insert(id, w);
  return new Response(null, { status: 204 });
}
