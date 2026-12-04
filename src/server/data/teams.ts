// Read side of the `teams` table: the cached team list and resolveTeam, which turns a team NAME (as picks,
// game_results or a feed spell it) into a teams row at read/render time. Nothing here writes, and nothing
// rewrites stored picks or game results - a name that doesn't resolve is simply null.
//
// Egress: one narrow read of every teams row (~139 rows x ~250 B, ~35 KB) per Data Cache fill, shared by all
// users, refreshed at most daily (and busted by the seed when it writes). Every resolveTeam call after that is
// an in-memory lookup.

import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import { buildTeamIndex, matchTeam, PRO_TEAM_LEAGUES, type TeamIndex } from "@/lib/team-identity";

export type Team = {
  id: string;
  sportKey: string;
  espnId: string;
  displayName: string;
  shortName: string;
  abbreviation: string;
  slug: string;
  logoUrl: string | null;
  aliases: string[];
};

const TEAMS_TTL_SECONDS = 24 * 60 * 60;

export const TEAM_SELECT = {
  id: true,
  sportKey: true,
  espnId: true,
  displayName: true,
  shortName: true,
  abbreviation: true,
  slug: true,
  logoUrl: true,
  aliases: true,
} as const;

export function loadTeams(): Promise<Team[]> {
  return cachedByTag(cacheKeys.teams(), TEAMS_TTL_SECONDS, () =>
    prisma.team.findMany({
      where: { sportKey: { in: PRO_TEAM_LEAGUES.map((l) => l.sportKey) } },
      select: TEAM_SELECT,
      orderBy: [{ sportKey: "asc" }, { displayName: "asc" }],
    })
  );
}

// The team `name` names in that league - sportKey is the Odds API key ("icehockey_nhl") or the sport label
// ("NHL"). Null for a league without teams rows, an unknown or ambiguous name. See team-identity.ts for the
// matching order.
export async function resolveTeam(sportKey: string, name: string): Promise<Team | null> {
  return matchTeam(buildTeamIndex(await loadTeams()), sportKey, name);
}

// For resolving many names in one render: one cached read and one index build, then synchronous lookups.
export async function getTeamResolver(): Promise<(sportKey: string, name: string) => Team | null> {
  const index: TeamIndex<Team> = buildTeamIndex(await loadTeams());
  return (sportKey, name) => matchTeam(index, sportKey, name);
}
