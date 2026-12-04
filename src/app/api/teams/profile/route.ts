import { requireUser } from "@/server/auth";
import { getTeamProfile } from "@/server/data/team-profiles";
import { toTeamSportKey } from "@/lib/team-identity";
import { RateLimiter, rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// The team profile modal's one read: GET /api/teams/profile?sport=NHL&team=carolina-hurricanes (team = slug
// or ESPN id). One team_profile_snapshots row (~1.5 KB) through getTeamProfile's Data Cache entry, shared by
// every user and busted only by the nightly profiles step - so a modal open is a DB read only on a cache fill.
// Signed-in users only, like the rest of /api. The row is the same for everyone, so the browser may keep it
// for 5 minutes (re-opening a team is free); `private` keeps it out of shared caches.
const perUserLimiter = new RateLimiter({ name: "team-profile-per-user", limit: 120, windowMs: 60_000 });

export async function GET(request: Request) {
  let user;
  try {
    user = await requireUser();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const sport = toTeamSportKey(params.get("sport") ?? "");
  const team = (params.get("team") ?? "").trim().toLowerCase();
  if (!sport || !/^[a-z0-9-]{1,64}$/.test(team)) return Response.json({ error: "invalid sport or team" }, { status: 400 });

  const limit = perUserLimiter.check(user.id);
  if (!limit.ok) return rateLimitResponse(limit.retryAfterSeconds);

  const profile = await getTeamProfile(sport, team);
  if (!profile) return Response.json({ error: "not found" }, { status: 404, headers: { "cache-control": "private, no-store" } });
  return Response.json({ profile }, { headers: { "cache-control": "private, max-age=300" } });
}
