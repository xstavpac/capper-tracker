// Seeds the `teams` table from ESPN's core API: every team of the five pro leagues in PRO_TEAM_LEAGUES, then the
// FBS + FCS (NCAAF) and Division I (NCAAB) programs in COLLEGE_TEAM_LEAGUES. Run by the team-data cron
// (app/api/cron/team-data), never by a local script against prod.
//
// Idempotent: rows are keyed (sportKey, espnId); a row is written only when one of its fields differs from
// what ESPN (plus the code-derived aliases) says now, so a normal nightly run writes nothing. A league whose
// fetch fails, or that comes back with fewer than TEAM_COUNT_FLOOR teams, is skipped whole - a partial ESPN
// answer never half-updates a league. Teams are never deleted (a relocated/renamed franchise keeps its row and
// ESPN id; a vanished id just stops being refreshed).
//
// Per run: per league 1 league read + 1 team-list read per group + one read per team (~139 pro + ~630 college
// reads, 6 in flight), and ONE narrow teams read (all rows, ~770 x ~250 B, ~190 KB).

import { prisma } from "@/lib/prisma";
import { TEAM_LEAGUES, type ProTeamLeague } from "@/lib/team-identity";
import { CROSS_SOURCE_TEAM_ALIASES, normalizeTeamName } from "@/lib/team-name-match";
import { normalizeEspnLogoUrl } from "@/lib/team-logo";
import { PRO_TEAM_ALIASES } from "@/lib/parse-catalog";
import { NHL_ESPN_TEAM_IDS } from "@/server/data/nhl-roster";
import { NBA_ESPN_TEAM_IDS } from "@/server/data/nba-roster";
import { NFL_ESPN_TEAM_IDS } from "@/server/data/nfl-roster";
import { espnCoreJson, mapLimit } from "@/server/data/espn-core";

export type TeamSeedRow = {
  sportKey: string;
  espnId: string;
  displayName: string;
  shortName: string;
  abbreviation: string;
  slug: string;
  logoUrl: string | null;
  aliases: string[];
};

// Below this many teams a league's ESPN answer is treated as partial and not written (smallest league: WNBA, 15).
// College leagues have their own, much higher floor (TeamLeague.college.teamCountFloor).
export const TEAM_COUNT_FLOOR = 12;
const floorOf = (league: ProTeamLeague) => league.college?.teamCountFloor ?? TEAM_COUNT_FLOOR;
const TEAM_FETCH_CONCURRENCY = 6;

// Former names still sitting in old picks / game_results, mapped by ESPN id (read off team-abbreviations.ts,
// which lists them; the ids were checked against ESPN's team list on 2026-12-03).
const FORMER_NAMES: Record<string, Record<string, string[]>> = {
  icehockey_nhl: { "129764": ["Utah Hockey Club"] },
  baseball_mlb: { "11": ["Oakland Athletics"] },
};

// The app's hard-coded ESPN id -> name tables. Their names match ESPN's displayName today; a name that ever
// drifts (a rename ESPN picks up first) is kept as an alias so the old spelling still resolves.
const ESPN_ID_TABLES: Record<string, readonly (readonly [string, string])[]> = {
  icehockey_nhl: NHL_ESPN_TEAM_IDS,
  basketball_nba: NBA_ESPN_TEAM_IDS,
  americanfootball_nfl: NFL_ESPN_TEAM_IDS,
};

/* eslint-disable @typescript-eslint/no-explicit-any */
// One ESPN core team document -> the row's ESPN-sourced fields (aliases filled by withAliases). Null for a
// document missing an id, name or slug, or for an all-star / inactive entry.
export function parseEspnTeam(sportKey: string, doc: any): Omit<TeamSeedRow, "aliases"> | null {
  if (!doc || typeof doc !== "object") return null;
  if (doc.isAllStar === true || doc.isActive === false) return null;
  const espnId = typeof doc.id === "string" ? doc.id : typeof doc.id === "number" ? String(doc.id) : null;
  const displayName = typeof doc.displayName === "string" ? doc.displayName.trim() : "";
  const slug = typeof doc.slug === "string" ? doc.slug.trim() : "";
  if (!espnId || !displayName || !slug) return null;
  const logos: any[] = Array.isArray(doc.logos) ? doc.logos : [];
  const logo =
    logos.find((l) => Array.isArray(l?.rel) && l.rel.includes("default") && !l.rel.includes("dark")) ?? logos.find((l) => typeof l?.href === "string");
  return {
    sportKey,
    espnId,
    displayName,
    shortName: (typeof doc.shortDisplayName === "string" && doc.shortDisplayName.trim()) || (typeof doc.name === "string" ? doc.name.trim() : displayName),
    abbreviation: typeof doc.abbreviation === "string" ? doc.abbreviation.trim() : "",
    slug,
    logoUrl: normalizeEspnLogoUrl(logo?.href),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// The other spellings the app's own tables already give this team, sorted and de-duplicated, never the team's
// displayName / shortName / abbreviation themselves (those are matched directly). Sources:
//   - PRO_TEAM_ALIASES (parse-catalog.ts): [alias, league label, canonical] - the canonical is the team's
//     lowercased mascot or full name; a row whose canonical names no current team ("coyotes") maps to nothing.
//   - CROSS_SOURCE_TEAM_ALIASES (team-name-match.ts): the other spelling of a pro row ("Los Angeles Clippers").
//   - FORMER_NAMES above, and any drifted name in the NHL/NBA/NFL ESPN id tables.
export function aliasesFor(team: Omit<TeamSeedRow, "aliases">, league: ProTeamLeague): string[] {
  const own = new Set([team.displayName, team.shortName, team.abbreviation].map(normalizeTeamName));
  const names = new Set<string>([normalizeTeamName(team.displayName), normalizeTeamName(team.shortName)]);
  const out: string[] = [];
  const add = (alias: string) => {
    const a = alias.trim();
    if (a && !own.has(normalizeTeamName(a)) && !out.some((x) => normalizeTeamName(x) === normalizeTeamName(a))) out.push(a);
  };
  for (const [alias, label, canonical] of PRO_TEAM_ALIASES) {
    if (label === league.label && names.has(normalizeTeamName(canonical))) add(alias);
  }
  for (const row of CROSS_SOURCE_TEAM_ALIASES[league.sportKey] ?? []) {
    if (row.some((spelling) => normalizeTeamName(spelling) === normalizeTeamName(team.displayName))) row.forEach(add);
  }
  for (const former of FORMER_NAMES[league.sportKey]?.[team.espnId] ?? []) add(former);
  for (const [id, name] of ESPN_ID_TABLES[league.sportKey] ?? []) if (id === team.espnId) add(name);
  return out.sort((a, b) => a.localeCompare(b));
}

type RefList = { count?: number; pageCount?: number; items?: { $ref?: string }[] };
const refsOf = (list: RefList | null) => (list?.items ?? []).map((i) => i.$ref).filter((r): r is string => typeof r === "string");

// A college league's team $refs: every team of each of its ESPN groups (regular season), de-duplicated by team
// id. A group answer that is paged or short of its own count is a partial one, and throws.
async function collegeTeamRefs(league: ProTeamLeague, year: number): Promise<string[]> {
  const byId = new Map<string, string>();
  for (const group of league.college?.groups ?? []) {
    const list = await espnCoreJson<RefList>(`${league.espnPath}/seasons/${year}/types/2/groups/${group}/teams?limit=1000`);
    const refs = refsOf(list);
    if ((list?.pageCount ?? 1) > 1 || (typeof list?.count === "number" && refs.length < list.count)) {
      throw new Error(`${league.label}: group ${group} came back partial (${refs.length} of ${list?.count})`);
    }
    for (const ref of refs) {
      const id = /\/teams\/(\d+)/.exec(ref)?.[1];
      if (id && !byId.has(id)) byId.set(id, ref);
    }
  }
  return [...byId.values()];
}

// Every active team of one league for its current season, as seed rows.
export async function fetchLeagueTeams(league: ProTeamLeague): Promise<TeamSeedRow[]> {
  const leagueDoc = await espnCoreJson<{ season?: { year?: number } }>(league.espnPath);
  const year = leagueDoc?.season?.year;
  if (typeof year !== "number") throw new Error(`${league.label}: ESPN league document has no season year`);
  const refs = league.college
    ? await collegeTeamRefs(league, year)
    : refsOf(await espnCoreJson<RefList>(`${league.espnPath}/seasons/${year}/teams?limit=100`));
  const docs = await mapLimit(refs, TEAM_FETCH_CONCURRENCY, (ref) => espnCoreJson(ref));
  const rows: TeamSeedRow[] = [];
  for (const doc of docs) {
    const team = parseEspnTeam(league.sportKey, doc);
    if (team) rows.push({ ...team, aliases: aliasesFor(team, league) });
  }
  return rows;
}

type ExistingTeam = TeamSeedRow & { id: string };

const sameRow = (a: TeamSeedRow, b: TeamSeedRow) =>
  a.displayName === b.displayName &&
  a.shortName === b.shortName &&
  a.abbreviation === b.abbreviation &&
  a.slug === b.slug &&
  a.logoUrl === b.logoUrl &&
  a.aliases.length === b.aliases.length &&
  a.aliases.every((x, i) => x === b.aliases[i]);

// Which fetched rows to create, which existing rows to update (by id), and how many are unchanged.
export function planTeamWrites(existing: readonly ExistingTeam[], fetched: readonly TeamSeedRow[]) {
  const byKey = new Map(existing.map((t) => [t.sportKey + "|" + t.espnId, t]));
  const create: TeamSeedRow[] = [];
  const update: { id: string; row: TeamSeedRow }[] = [];
  let unchanged = 0;
  for (const row of fetched) {
    const cur = byKey.get(row.sportKey + "|" + row.espnId);
    if (!cur) create.push(row);
    else if (!sameRow(cur, row)) update.push({ id: cur.id, row });
    else unchanged++;
  }
  return { create, update, unchanged };
}

export type TeamSeedLeagueOutcome = {
  league: string;
  status: "ok" | "skipped" | "failed";
  teams: number;
  created: number;
  updated: number;
  unchanged: number;
  error?: string;
};

export async function seedTeams(leagues: readonly ProTeamLeague[] = TEAM_LEAGUES): Promise<{ leagues: TeamSeedLeagueOutcome[]; wrote: boolean }> {
  const existing = await prisma.team.findMany({
    where: { sportKey: { in: leagues.map((l) => l.sportKey) } },
    select: { id: true, sportKey: true, espnId: true, displayName: true, shortName: true, abbreviation: true, slug: true, logoUrl: true, aliases: true },
  });
  const outcomes: TeamSeedLeagueOutcome[] = [];
  let wrote = false;
  for (const league of leagues) {
    const base = { league: league.label, teams: 0, created: 0, updated: 0, unchanged: 0 };
    let fetched: TeamSeedRow[];
    try {
      fetched = await fetchLeagueTeams(league);
    } catch (err) {
      outcomes.push({ ...base, status: "failed", error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
      continue;
    }
    if (fetched.length < floorOf(league)) {
      outcomes.push({ ...base, status: "skipped", teams: fetched.length, error: `only ${fetched.length} teams from ESPN` });
      continue;
    }
    const plan = planTeamWrites(existing, fetched);
    try {
      if (plan.create.length) await prisma.team.createMany({ data: plan.create, skipDuplicates: true });
      for (const { id, row } of plan.update) {
        await prisma.team.update({
          where: { id },
          data: { displayName: row.displayName, shortName: row.shortName, abbreviation: row.abbreviation, slug: row.slug, logoUrl: row.logoUrl, aliases: row.aliases },
          select: { id: true },
        });
      }
    } catch (err) {
      outcomes.push({ ...base, status: "failed", teams: fetched.length, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
      continue;
    }
    if (plan.create.length || plan.update.length) wrote = true;
    outcomes.push({ ...base, status: "ok", teams: fetched.length, created: plan.create.length, updated: plan.update.length, unchanged: plan.unchanged });
  }
  return { leagues: outcomes, wrote };
}
