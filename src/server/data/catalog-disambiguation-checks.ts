// Session-free cores of the catalog-disambiguation checks. The "use server" wrappers in
// actions/disambiguate-catalog.ts add requireUser(); the unattended ingest path calls these directly.
import {
  resolveGameForNickname,
  getLiveScoresForSport,
  getOddsListForSport,
  getBoardOddsForSport,
  getNcaafUpcomingFcsGames,
  RESOLVABLE_SPORT_KEYS,
  type OddsLoader,
} from "@/server/data/odds";
import { SPORT_LABEL_TO_KEY } from "@/lib/sport-seasons";
import { hasGameWithinActivityWindow, type ScheduleCheckQuery } from "@/lib/ambiguous-hierarchy";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  HISTORY_WINDOW_DAYS,
  postedLinesForSchool,
  type CapperLeagueHistory,
  type CollegeLineQuery,
  type PostedLinesByTeam,
} from "@/lib/college-line-signal";

export type { ScheduleCheckQuery };

// The primary signal in the catalog-import disambiguation hierarchy (see
// ambiguous-hierarchy.ts) - for each (nickname, candidate sport) pair, looks
// up whether that sport's schedule has a game for that team RIGHT NOW
// (~yesterday..tomorrow). Runs before the calendar/season check now, not
// after. Uses resolveGameForNickname - the exact same live-game data source
// the real import uses to match picks to games - with nearTermOnly, so it
// answers "is playing now", NOT "has a game somewhere in the posted
// schedule" (which is what import game-matching wants, and which would let a
// daily-sport team out-vote a weekly team just by playing every day).
export async function runTeamScheduleCheck(queries: ScheduleCheckQuery[]): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await Promise.all(
    queries.map(async ({ nickname, sport, upcomingOnly }) => {
      const sportKey = SPORT_LABEL_TO_KEY[sport];
      const mapKey = nickname + "|" + sport;
      // No live score source wired up for this sport at all (see
      // RESOLVABLE_SPORT_KEYS) - can't confirm a game either way, so this
      // pair contributes nothing to narrowing rather than being treated as
      // a confident "no game today".
      if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) {
        result[mapKey] = false;
        return;
      }
      const { game } = await resolveGameForNickname(sportKey, nickname, { nearTermOnly: true, upcomingOnly });
      result[mapKey] = game !== null;
      console.log(
        "[catalog-disambiguation] schedule check:",
        nickname,
        sport,
        upcomingOnly ? "(not final)" : "",
        "->",
        game !== null ? "has a game today" : "no game today"
      );
    })
  );
  return result;
}

// Step 2's in-progress check (ambiguous-hierarchy.ts HierarchyDeps.runInProgressCheck): for each (nickname,
// candidate sport), whether that team has a game going on RIGHT NOW. The same cached score feed the schedule
// check above reads (no extra fetch, no database read).
export async function runTeamInProgressCheck(queries: ScheduleCheckQuery[]): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await Promise.all(
    queries.map(async ({ nickname, sport }) => {
      const sportKey = SPORT_LABEL_TO_KEY[sport];
      const mapKey = nickname + "|" + sport;
      if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) {
        result[mapKey] = false;
        return;
      }
      const { game } = await resolveGameForNickname(sportKey, nickname, { inProgressOnly: true });
      result[mapKey] = game !== null;
      if (game) console.log("[catalog-disambiguation] in-progress check:", nickname, sport, "-> game in progress");
    })
  );
  return result;
}

// The schedule-check tiebreaker in ambiguous-hierarchy.ts - answers "does
// this candidate have a real game ANYWHERE on the posted schedule" rather
// than checkAmbiguousTeamSchedules' "is playing right now". Same
// resolveGameForNickname call, just without nearTermOnly, so it also
// consults the full posted-schedule odds feed - a team playing later this
// week still counts. Only ever called for the runner-up candidate(s) of a
// key the near-term check already narrowed to one match.
// getOdds: the request's one odds loader (createRequestOddsLoader) when the caller has one - the catalog ingest
// passes its own so each sport's snapshot is read once per request. Defaults to getOddsListForSport: both checks read
// only whether a team or league has a game and when, never a price.
export async function runTeamWideScheduleCheck(queries: ScheduleCheckQuery[], getOdds: OddsLoader = getOddsListForSport): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await Promise.all(
    queries.map(async ({ nickname, sport, upcomingOnly }) => {
      const sportKey = SPORT_LABEL_TO_KEY[sport];
      const mapKey = nickname + "|" + sport;
      if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) {
        result[mapKey] = false;
        return;
      }
      const { game } = await resolveGameForNickname(sportKey, nickname, { upcomingOnly, getOdds });
      result[mapKey] = game !== null;
      console.log(
        "[catalog-disambiguation] wide schedule tiebreaker check:",
        nickname,
        sport,
        "->",
        game !== null ? "has a real scheduled game" : "nothing on the schedule"
      );
    })
  );
  return result;
}

// Step 1b of the hierarchy (see ambiguous-hierarchy.ts): for each candidate
// league, whether it has a game within LEAGUE_ACTIVITY_WINDOW_DAYS of the
// import, read from the same two feeds the import matches games against - the
// score feed first, then the posted-schedule odds feed (and, for NCAAF, the
// week-ahead FCS schedule), which is only read when the score feed shows
// nothing in the window.
//
// A league is reported `false` only when its feeds were read and hold no game
// in the window. A league with no feed wired up (KBO, CFL) or whose read threw
// is left out of the result - "couldn't tell", which the hierarchy never drops.
// getOdds: as on runTeamWideScheduleCheck.
export async function runLeagueActivityCheck(
  sports: string[],
  referenceIso: string,
  getOdds: OddsLoader = getOddsListForSport
): Promise<Record<string, boolean>> {
  const referenceDate = new Date(referenceIso);
  const result: Record<string, boolean> = {};
  await Promise.all(
    sports.map(async (sport) => {
      const sportKey = SPORT_LABEL_TO_KEY[sport];
      if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) return;
      try {
        let active = hasGameWithinActivityWindow(await getLiveScoresForSport(sportKey), referenceDate);
        if (!active) active = hasGameWithinActivityWindow(await getOdds(sportKey), referenceDate);
        if (!active && sportKey === "americanfootball_ncaaf") {
          active = hasGameWithinActivityWindow(await getNcaafUpcomingFcsGames(), referenceDate);
        }
        result[sport] = active;
      } catch (err) {
        console.log(
          "[catalog-disambiguation] league activity read failed, leaving the league undecided:",
          sport,
          err instanceof Error ? err.message : err
        );
      }
    })
  );
  console.log("[catalog-disambiguation] league activity:", result);
  return result;
}

// Option D, line signal: each queried school's posted spread / total in its next game, per
// league. One board read per league (getBoardOddsForSport: the projection /live already
// warms, first book carrying each market, so a cache hit costs no DB bytes). A school
// with no upcoming game on a board, or a league out of season, is left out - the
// hierarchy reads that as "no posted line".
export async function runCollegeLineCheck(queries: CollegeLineQuery[]): Promise<PostedLinesByTeam> {
  const result: PostedLinesByTeam = {};
  const now = new Date();
  const sports = Array.from(new Set(queries.map((q) => q.sport)));
  await Promise.all(
    sports.map(async (sport) => {
      const sportKey = SPORT_LABEL_TO_KEY[sport];
      if (!sportKey) return;
      const games = await getBoardOddsForSport(sportKey);
      for (const q of queries) {
        if (q.sport !== sport) continue;
        const lines = postedLinesForSchool(games, q.nickname, sportKey, now);
        if (lines) result[q.nickname + "|" + sport] = lines;
      }
    })
  );
  return result;
}

// Option D, history signal: the importing user's own graded NCAAF / NCAAB picks per
// capper over HISTORY_WINDOW_DAYS. One grouped read (<= 2 rows per capper): sports.name
// is exactly 'NCAAF' / 'NCAAB' (prisma/seed.ts; resolveOrCreateSportId); copies delivered
// to this user by someone else are not their history; only graded rows count, so a pick
// once filed under the wrong league (which fails to grade) can't feed the next answer.
// Uses @@index([userId, capperId]); cappers are matched on lower(name), the unique key.
export async function runCapperLeagueHistory(userId: string, capperNames: string[]): Promise<CapperLeagueHistory> {
  const names = Array.from(new Set(capperNames.map((n) => n.toLowerCase())));
  if (names.length === 0) return {};
  const since = new Date(Date.now() - HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<{ capper: string; league: string; n: number }[]>(Prisma.sql`
    SELECT lower(c.name) AS capper, s.name AS league, count(*)::int AS n
    FROM picks p
    JOIN cappers c ON c.id = p."capperId" AND c."userId" = ${userId}
    JOIN sports s ON s.id = p."sportId"
    WHERE p."userId" = ${userId}
      AND lower(c.name) = ANY(${names}::text[])
      AND p."isRecipientCopy" = false
      AND s.name IN ('NCAAF', 'NCAAB')
      AND p."gameTime" >= ${since}
      AND p.status IN ('WIN', 'LOSS', 'PUSH')
    GROUP BY 1, 2`);
  const out: CapperLeagueHistory = {};
  for (const r of rows) {
    const entry = (out[r.capper] ??= { NCAAF: 0, NCAAB: 0 });
    if (r.league === "NCAAF" || r.league === "NCAAB") entry[r.league] += r.n;
  }
  return out;
}
