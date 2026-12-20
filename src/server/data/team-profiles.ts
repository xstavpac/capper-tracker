// Team profiles: the team-data cron's "profiles" step (after "lines") writes one team_profile_snapshots row
// per team (pro leagues, then NCAAF and NCAAB), and getTeamProfile reads one back. A modal needs exactly that
// one row.
//
// Per league, the step:
//   - is skipped when nothing could have changed: the lines step wrote no final for this league this run AND
//     every team already has a row for the current season (e.g. MLB / WNBA in the off-season). `force` (a
//     profiles-only run) recomputes every league;
//   - reads the league's teams (teams table) and its finished regular-season games with lines
//     (team_game_lines, 9 narrow columns), once for the whole league;
//   - reads each team's ESPN /record and /statistics (2 ESPN reads per team, 8 in flight);
//   - upserts every team's row (overwrite, no history), then the route busts the profiles tag once.
// A team whose ESPN record read fails keeps its previous row (and is counted as failed).
//
// College differences: ESPN keeps no season record for a few FCS / new Division I programs, so a college team
// with no record is counted as noRecord, not failed, and the "already current" skip allows for up to
// COLLEGE_NO_RECORD_ALLOWANCE such teams. Where ESPN's record has no home / road / last-ten split, those are
// worked out from team_game_lines (games between two seeded teams only). Egress: the NCAAB lines read grows to
// ~5,500 rows x ~100 B (~550 KB) by March, once a night; NCAAF is read once, then skipped (its season is over).

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import { TEAM_LEAGUES, toTeamSportKey, type ProTeamLeague } from "@/lib/team-identity";
import { computeTeamBettingRecords, homeAwayStraightUp, lastTenOneGoalLosses, lastTenResults, lastTenStraightUp, type LineGame } from "@/lib/team-betting-records";
import { pickTeamStats, recordStatValues, statisticsValues, type TeamStat } from "@/lib/team-profile-stats";
import { espnCoreJson } from "@/server/data/espn-core";
import { createLimiter, etDay, fetchSeasonWindow, REGULAR_SEASON_TYPE } from "@/server/data/team-lines";

const ESPN_CONCURRENCY = 8;
const COLLEGE_NO_RECORD_ALLOWANCE = 10;

/* eslint-disable @typescript-eslint/no-explicit-any */
// ESPN /record -> the straight-up part of a profile. items are typed "total", "home", "road", "lasttengames".
export function parseRecord(sportKey: string, doc: any) {
  const items: any[] = Array.isArray(doc?.items) ? doc.items : [];
  const item = (type: string) => items.find((i) => i?.type === type);
  const total = item("total");
  if (!total) return null;
  const t = recordStatValues(total);
  const streak = t.get("streak") ?? 0;
  const summary = (type: string) => (typeof item(type)?.summary === "string" ? (item(type).summary as string) : null);
  return {
    wins: Math.round(t.get("wins") ?? 0),
    losses: Math.round(t.get("losses") ?? 0),
    otLosses: sportKey === "icehockey_nhl" ? Math.round(t.get("otLosses") ?? 0) : null,
    ties: sportKey === "americanfootball_nfl" ? Math.round(t.get("ties") ?? 0) : null,
    homeRecord: summary("home"), // null where ESPN has no split (some college records): computed from lines
    awayRecord: summary("road") ?? summary("away"),
    last10Record: summary("lasttengames"), // null for the NFL: computed from lines instead
    streak: streak > 0 ? `W${Math.round(streak)}` : streak < 0 ? `L${Math.round(-streak)}` : null,
    totalStats: t,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type TeamProfileLeagueOutcome = { league: string; status: "ok" | "skipped" | "failed"; written: number; failedTeams: number; noRecord?: number; reason?: string };

export async function writeTeamProfiles(opts: {
  force: boolean;
  finalsWrittenByLeague: Record<string, number>; // league label -> finals the lines step wrote this run
  leagues?: readonly ProTeamLeague[];
  now?: Date;
}): Promise<TeamProfileLeagueOutcome[]> {
  const now = opts.now ?? new Date();
  const limited = createLimiter(ESPN_CONCURRENCY);
  const outcomes: TeamProfileLeagueOutcome[] = [];
  for (const league of opts.leagues ?? TEAM_LEAGUES) {
    const out: TeamProfileLeagueOutcome = { league: league.label, status: "ok", written: 0, failedTeams: 0 };
    outcomes.push(out);
    try {
      const win = await fetchSeasonWindow(league, limited);
      if (!win || win.firstDay > etDay(now)) {
        Object.assign(out, { status: "skipped", reason: "regular season not started" });
        continue;
      }
      const teams = await prisma.team.findMany({
        where: { sportKey: league.sportKey },
        select: { espnId: true, slug: true, displayName: true, shortName: true, abbreviation: true, logoUrl: true },
      });
      if (teams.length === 0) {
        Object.assign(out, { status: "skipped", reason: "no teams rows" });
        continue;
      }
      if (!opts.force && !(opts.finalsWrittenByLeague[league.label] > 0)) {
        const current = await prisma.teamProfileSnapshot.count({ where: { sportKey: league.sportKey, season: win.year } });
        if (current >= teams.length - (league.college ? COLLEGE_NO_RECORD_ALLOWANCE : 0)) {
          Object.assign(out, { status: "skipped", reason: "no new finals" });
          continue;
        }
      }
      const seasonDoc = await limited(() => espnCoreJson<{ displayName?: string }>(`${league.espnPath}/seasons/${win.year}`));
      const seasonLabel = `${seasonDoc?.displayName ?? win.year} Regular Season`;
      const rows = await prisma.teamGameLine.findMany({
        where: { sportKey: league.sportKey, season: win.year, seasonType: REGULAR_SEASON_TYPE, status: "final", homeScore: { not: null }, awayScore: { not: null } },
        select: { espnEventId: true, gameDate: true, homeEspnId: true, awayEspnId: true, homeScore: true, awayScore: true, closeSpreadHome: true, closeTotal: true, closeMlHome: true, closeMlAway: true },
      });
      const games = rows as LineGame[]; // scores filtered non-null above

      // NHL last-10 letters: a one-goal loss is "O" when it went past regulation (ESPN status period > 3: 4 = OT,
      // 5 = shootout). One status read per such game, shared by both teams (~1-3 per team).
      const isNhl = league.sportKey === "icehockey_nhl";
      const overtimeChecks = new Map<string, Promise<boolean>>();
      const wentToOvertime = (eventId: string) => {
        let p = overtimeChecks.get(eventId);
        if (!p) {
          p = limited(() => espnCoreJson<{ period?: number }>(`${league.espnPath}/events/${eventId}/competitions/${eventId}/status`)).then((d) => Number(d?.period) > 3);
          overtimeChecks.set(eventId, p);
        }
        return p;
      };

      const base = `${league.espnPath}/seasons/${win.year}/types/${REGULAR_SEASON_TYPE}/teams`;
      await Promise.all(
        teams.map(async (team) => {
          try {
            const [recordDoc, statsDoc] = await Promise.all([
              limited(() => espnCoreJson(`${base}/${team.espnId}/record`)),
              limited(() => espnCoreJson(`${base}/${team.espnId}/statistics`)),
            ]);
            const rec = parseRecord(league.sportKey, recordDoc);
            if (!rec && league.college) {
              out.noRecord = (out.noRecord ?? 0) + 1;
              return;
            }
            if (!rec) throw new Error("no record");
            const stats: TeamStat[] = pickTeamStats(league.sportKey, statisticsValues(statsDoc), rec.totalStats);
            const b = computeTeamBettingRecords(team.espnId, games);
            const overtime = new Set<string>();
            if (isNhl) {
              for (const g of lastTenOneGoalLosses(team.espnId, games)) {
                if (g.espnEventId && (await wentToOvertime(g.espnEventId))) overtime.add(g.espnEventId);
              }
            }
            const last10Results = lastTenResults(team.espnId, games, (g) => !!g.espnEventId && overtime.has(g.espnEventId));
            const data = {
              slug: team.slug,
              displayName: team.displayName,
              shortName: team.shortName,
              abbreviation: team.abbreviation,
              logoUrl: team.logoUrl,
              season: win.year,
              seasonLabel,
              wins: rec.wins,
              losses: rec.losses,
              otLosses: rec.otLosses,
              ties: rec.ties,
              homeRecord: rec.homeRecord ?? homeAwayStraightUp(team.espnId, games, true),
              awayRecord: rec.awayRecord ?? homeAwayStraightUp(team.espnId, games, false),
              last10Record: rec.last10Record ?? lastTenStraightUp(team.espnId, games),
              last10Results: last10Results || null,
              streak: rec.streak,
              atsW: b.ats.all.w, atsL: b.ats.all.l, atsP: b.ats.all.p,
              atsHomeW: b.ats.home.w, atsHomeL: b.ats.home.l, atsHomeP: b.ats.home.p,
              atsAwayW: b.ats.away.w, atsAwayL: b.ats.away.l, atsAwayP: b.ats.away.p,
              atsLast10W: b.ats.last10.w, atsLast10L: b.ats.last10.l, atsLast10P: b.ats.last10.p,
              ouO: b.ou.all.o, ouU: b.ou.all.u, ouP: b.ou.all.p,
              ouHomeO: b.ou.home.o, ouHomeU: b.ou.home.u, ouHomeP: b.ou.home.p,
              ouAwayO: b.ou.away.o, ouAwayU: b.ou.away.u, ouAwayP: b.ou.away.p,
              ouLast10O: b.ou.last10.o, ouLast10U: b.ou.last10.u, ouLast10P: b.ou.last10.p,
              mlFavW: b.ml.fav.w, mlFavL: b.ml.fav.l, mlDogW: b.ml.dog.w, mlDogL: b.ml.dog.l,
              stats: stats as unknown as Prisma.InputJsonValue,
            };
            await prisma.teamProfileSnapshot.upsert({
              where: { sportKey_espnId: { sportKey: league.sportKey, espnId: team.espnId } },
              create: { sportKey: league.sportKey, espnId: team.espnId, ...data },
              update: data,
              select: { id: true },
            });
            out.written++;
          } catch (err) {
            out.failedTeams++;
            out.reason ??= `${team.espnId}: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`;
          }
        })
      );
      if (out.failedTeams > 0) out.status = "failed";
    } catch (err) {
      Object.assign(out, { status: "failed", reason: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
    }
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

const PROFILE_SELECT = {
  sportKey: true, espnId: true, slug: true, displayName: true, shortName: true, abbreviation: true, logoUrl: true,
  season: true, seasonLabel: true, wins: true, losses: true, otLosses: true, ties: true,
  homeRecord: true, awayRecord: true, last10Record: true, last10Results: true, streak: true,
  atsW: true, atsL: true, atsP: true, atsHomeW: true, atsHomeL: true, atsHomeP: true,
  atsAwayW: true, atsAwayL: true, atsAwayP: true, atsLast10W: true, atsLast10L: true, atsLast10P: true,
  ouO: true, ouU: true, ouP: true, ouHomeO: true, ouHomeU: true, ouHomeP: true,
  ouAwayO: true, ouAwayU: true, ouAwayP: true, ouLast10O: true, ouLast10U: true, ouLast10P: true,
  mlFavW: true, mlFavL: true, mlDogW: true, mlDogL: true, stats: true, updatedAt: true,
} as const;

// updatedAt is an ISO string: the Data Cache stores JSON, so a Date would come back as a string anyway.
export type TeamProfile = Omit<Prisma.TeamProfileSnapshotGetPayload<{ select: typeof PROFILE_SELECT }>, "stats" | "updatedAt"> & {
  stats: TeamStat[];
  updatedAt: string;
};

const PROFILE_TTL_SECONDS = 24 * 60 * 60;

// One team's profile row: sportKey is the Odds API key or the label ("NHL"); slugOrEspnId is the team's slug
// ("carolina-hurricanes") or ESPN id ("7"). Null when the league has no profiles or the team isn't found.
// Cached per team (busted by the nightly profiles step); one ~1 KB row per Data Cache fill.
export async function getTeamProfile(sportKeyOrLabel: string, slugOrEspnId: string): Promise<TeamProfile | null> {
  const sportKey = toTeamSportKey(sportKeyOrLabel);
  const id = slugOrEspnId.trim().toLowerCase();
  if (!sportKey || !id) return null;
  return cachedByTag(
    cacheKeys.teamProfile(sportKey, id),
    PROFILE_TTL_SECONDS,
    async () => {
      const row = await prisma.teamProfileSnapshot.findFirst({
        where: { sportKey, ...(/^\d+$/.test(id) ? { espnId: id } : { slug: id }) },
        select: PROFILE_SELECT,
      });
      if (!row) return null;
      const profile: TeamProfile = {
        ...row,
        stats: (Array.isArray(row.stats) ? row.stats : []) as unknown as TeamStat[],
        updatedAt: row.updatedAt.toISOString(),
      };
      return profile;
    },
    [cacheKeys.teamProfilesTag()]
  );
}
