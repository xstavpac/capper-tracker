import { requireUser } from "@/server/auth";
import { loadTeams } from "@/server/data/teams";

export const dynamic = "force-dynamic";

// Every pro team's identity, for the client-side name -> team lookup behind TeamLink
// (components/teams/team-link.tsx): one fetch per page load, shared by every team name on the page, so a list
// of picks or games never costs a request (or a DB read) per name. Served from loadTeams' Data Cache entry
// (~139 rows, shared by all users, 24 h), so this is a DB read only on a cache fill. ~25 KB; the browser may
// keep it an hour.
export async function GET() {
  try {
    await requireUser();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }
  const teams = (await loadTeams()).map((t) => ({
    sportKey: t.sportKey,
    slug: t.slug,
    displayName: t.displayName,
    shortName: t.shortName,
    abbreviation: t.abbreviation,
    aliases: t.aliases,
  }));
  return Response.json({ teams }, { headers: { "cache-control": "private, max-age=3600" } });
}
