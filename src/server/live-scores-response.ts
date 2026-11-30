// The body of GET /api/live/scores, with its two collaborators passed in so the
// auth boundary and the response shape can be tested without Supabase, a
// database or the odds feed (live-scores-response-acceptance-test.ts).
//
// Behind a session for consistency with the rest of the app - the underlying
// score data isn't sensitive, but this is an externally-pollable endpoint and
// every other data path here already requires a session. Only the session is
// needed, not a users row (requireSession, auth-session.ts): the route polls
// every 25 s per open tab and used to read `users` on each call to throw the
// row away.
//
// Two forms:
//   ?sport=<key>            -> { scores }                  (the Live tab)
//   ?sports=<a>,<b>,...     -> { scoresBySport: { <key>: [...] } }
// Both read through the same getScores, so the multi-sport form shares each
// sport's existing cache entry and adds no upstream fetch of its own.
export type LiveScoresDeps = {
  requireSession: () => Promise<unknown>;
  getScores: (sportKey: string) => Promise<unknown>;
  // The leagues ?sports= accepts (LIVE_SPORTS).
  sports: readonly { key: string; label: string }[];
};

// The sport keys a ?sports= value names, each by key or league label, without
// repeats. Null when it holds an unknown or blank entry, or lists more entries
// than there are known leagues.
export function parseSportsParam(value: string, sports: LiveScoresDeps["sports"]): string[] | null {
  const parts = value.split(",");
  if (parts.length > sports.length) return null;
  const keys: string[] = [];
  for (const part of parts) {
    const wanted = part.trim();
    const sport = sports.find((s) => s.key === wanted || s.label === wanted);
    if (!sport) return null;
    if (!keys.includes(sport.key)) keys.push(sport.key);
  }
  return keys;
}

// One sport's failed read leaves that key out (the client keeps what it had);
// the request fails only when every sport did.
async function multiSportResponse(keys: string[], getScores: LiveScoresDeps["getScores"]): Promise<Response> {
  const results = await Promise.allSettled(keys.map((key) => getScores(key)));
  const scoresBySport: Record<string, unknown> = {};
  results.forEach((r, i) => {
    if (r.status === "fulfilled") scoresBySport[keys[i]] = r.value;
    else console.error("[live-scores] score read failed for", keys[i], r.reason);
  });
  if (Object.keys(scoresBySport).length === 0) throw (results[0] as PromiseRejectedResult).reason;
  return Response.json({ scoresBySport });
}

export async function liveScoresResponse(request: Request, deps: LiveScoresDeps): Promise<Response> {
  try {
    await deps.requireSession();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const sportKey = searchParams.get("sport");
  const sportsParam = searchParams.get("sports");
  if (sportsParam !== null) {
    if (sportKey !== null) {
      return Response.json({ error: "use sport or sports, not both" }, { status: 400 });
    }
    const keys = parseSportsParam(sportsParam, deps.sports);
    if (!keys) {
      return Response.json({ error: "invalid sports" }, { status: 400 });
    }
    return multiSportResponse(keys, deps.getScores);
  }
  if (!sportKey) {
    return Response.json({ error: "missing sport" }, { status: 400 });
  }

  const scores = await deps.getScores(sportKey);
  return Response.json({ scores });
}
