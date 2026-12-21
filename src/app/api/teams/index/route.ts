import { requireUser } from "@/server/auth";
import { loadCollegeTeams, loadTeams } from "@/server/data/teams";
import { isCollegeTeamLeague } from "@/lib/team-identity";

export const dynamic = "force-dynamic";

// Team identities for the client-side name -> team lookup behind TeamLink (components/teams/team-link.tsx): one
// fetch per page load and list, shared by every team name on the page, so a list of picks or games never costs
// a request (or a DB read) per name.
//   GET /api/teams/index                          every pro team (~139 rows, ~25 KB)
//   GET /api/teams/index?league=basketball_ncaab  one college league (NCAAF ~265 / NCAAB ~365 rows, ~45-60 KB,
//                                                 much less gzipped), asked for only when a page shows a name
//                                                 from that league. College rows also carry logoUrl (the
//                                                 seed's stored ESPN logo) for the Parlay Generator's leg logos;
//                                                 the pro list doesn't, since pro logos are built in.
// Each is served from its own Data Cache entry (shared by all users, 24 h), so this is a DB read only on a cache
// fill. The browser may keep it an hour.
export async function GET(request: Request) {
  try {
    await requireUser();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const league = new URL(request.url).searchParams.get("league");
  if (league !== null && !isCollegeTeamLeague(league)) return Response.json({ error: "invalid league" }, { status: 400 });
  const rows = league === null ? await loadTeams() : await loadCollegeTeams(league);
  const teams = rows.map((t) => ({
    sportKey: t.sportKey,
    slug: t.slug,
    displayName: t.displayName,
    shortName: t.shortName,
    abbreviation: t.abbreviation,
    aliases: t.aliases,
    ...(league !== null ? { logoUrl: t.logoUrl } : {}),
  }));
  return Response.json({ teams }, { headers: { "cache-control": "private, max-age=3600" } });
}
