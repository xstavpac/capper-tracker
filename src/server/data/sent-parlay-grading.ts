// Grading for the My Parlays legs that can't take their pick's grade: a leg sent at another line than its pick
// (lineAdjusted), and a Hybrid leg (no pick at all). Every other leg reads its pick's status (lib/parlay/my-parlays.ts
// legStatusOf), so it is never read or written here.
//
// Runs inside the grade-picks cron (grading-run.ts gradeSportRun), against the sport's shared candidate pool - the
// same finals, the same matching (matchAgainstPool) and the same graders as a pick: resolveOutcome / gradePick at the
// leg's own line, and gradePlayerProp with the text rewritten at the sent line (textAtLine). No new cron, no new
// score read.
//
// A match is taken as matchGameResult gives it, exact or fuzzy: a fuzzy one is the same two teams by full identity
// (teamNamesMatch), listed the other way round or spelled differently - a neutral site - and resolveOutcome grades by
// team, never by position. A leg with no final stays PENDING ("not graded yet"); its ticket settles by time.
//
// Writes only the leg's status, gated on PENDING. The ticket cache (tag my-parlays:<user>) holds no status of these
// legs - the page reads them by id (server/data/my-parlays.ts getLegOwnStatuses) - so nothing is invalidated.
import type { BetType, Period, PickedSide, PropMarket } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { gradePlayerProp, loadCandidatePool, matchAgainstPool, regradeLookbackCutoff, resolveOutcome, type CandidatePool } from "@/server/data/grading";
import { textAtLine } from "@/lib/parlay/exposure";

// Same cap as the other leg passes: the backlog left over is graded next run.
export const MAX_SENT_LEGS_PER_RUN = 500;
const WRITE_CONCURRENCY = 50;

// Only the columns the matching and the graders read.
export const SENT_LEG_GRADING_SELECT = {
  id: true,
  gameTime: true,
  homeTeam: true,
  awayTeam: true,
  leagueName: true,
  betType: true,
  period: true,
  betDetail: true,
  line: true,
  lineAdjusted: true,
  pickedSide: true,
  playerName: true,
  propMarket: true,
} as const;

export type DueSentLeg = {
  id: string;
  gameTime: Date;
  homeTeam: string;
  awayTeam: string;
  leagueName: string;
  betType: BetType;
  period: Period;
  betDetail: string | null;
  line: number | null;
  lineAdjusted: boolean;
  pickedSide: PickedSide | null;
  playerName: string | null;
  propMarket: PropMarket | null;
};

// The legs graded here: PENDING, own-graded (no pick, or sent at another line), of this sport, started already
// (a final can only exist for a game that has started) and inside the grading lookback. Oldest first, capped.
export function dueSentLegsWhere(sportName: string, now: Date = new Date()) {
  return {
    status: "PENDING" as const,
    leagueName: sportName,
    gameTime: { gte: regradeLookbackCutoff(now), lte: now },
    OR: [{ pickId: null }, { lineAdjusted: true }],
  };
}

// The leagues that have at least one due leg, in ONE grouped read for the whole cron run: the run then reads legs only
// for those leagues (readDueSentLegs) and skips the rest, instead of one empty read per league per run (prod
// 2026-12-07: ~650 reads a day averaging 0.7 rows). Same filter as dueSentLegsWhere, without the league.
export async function readLeaguesWithDueSentLegs(now: Date = new Date()): Promise<Set<string>> {
  const { leagueName: _league, ...where } = dueSentLegsWhere("", now);
  const rows = await prisma.sentParlayLeg.groupBy({ by: ["leagueName"], where });
  return new Set(rows.map((r) => r.leagueName));
}

export async function readDueSentLegs(sportName: string, max = MAX_SENT_LEGS_PER_RUN, now: Date = new Date()): Promise<{ toProcess: DueSentLeg[]; remaining: number }> {
  const rows = (await prisma.sentParlayLeg.findMany({
    where: dueSentLegsWhere(sportName, now),
    select: SENT_LEG_GRADING_SELECT,
    orderBy: { gameTime: "asc" },
    take: max + 1,
  })) as DueSentLeg[];
  // "More than this run takes" is all the cron log needs - no count query.
  return { toProcess: rows.slice(0, max), remaining: rows.length > max ? 1 : 0 };
}

// The outcome of one leg against its matched final, or null when it can't be graded.
export async function sentLegOutcome(leg: DueSentLeg, game: Parameters<typeof resolveOutcome>[1] & { externalId: string }, sportName: string): ReturnType<typeof gradePlayerProp> {
  if (leg.betType === "PLAYER_PROP") {
    const betDetail = textAtLine({ ...leg, period: leg.period, leagueName: sportName });
    return gradePlayerProp({ playerName: leg.playerName, propMarket: leg.propMarket, betDetail, homeTeam: leg.homeTeam, awayTeam: leg.awayTeam, period: leg.period }, game.externalId, sportName);
  }
  // resolveOutcome reads `line` before the text for spreads and totals, and the stored side for a side bet - the
  // leg's own (sent) line and side.
  return resolveOutcome(leg, game);
}

export async function gradeSentLegPool(
  legs: DueSentLeg[],
  sportKey: string,
  sportName: string,
  sharedPool?: CandidatePool
): Promise<{ graded: number; notMatched: number }> {
  if (legs.length === 0) return { graded: 0, notMatched: 0 };
  const pool = sharedPool ?? (await loadCandidatePool(sportKey, legs.map((l) => l.gameTime.getTime())));
  const matches = await matchAgainstPool(legs, pool);

  let graded = 0;
  let notMatched = 0;
  for (let i = 0; i < legs.length; i += WRITE_CONCURRENCY) {
    const chunk = legs.slice(i, i + WRITE_CONCURRENCY);
    const done = await Promise.all(
      chunk.map(async (leg) => {
        const m = matches.get(leg) ?? null;
        if (!m) return false;
        const outcome = await sentLegOutcome(leg, m.game, sportName);
        if (!outcome) return false;
        // Gated on PENDING: a leg graded already, or deleted with its ticket mid-run, matches no row.
        const { count } = await prisma.sentParlayLeg.updateMany({ where: { id: leg.id, status: "PENDING" }, data: { status: outcome } });
        return count === 1;
      })
    );
    for (const ok of done) ok ? graded++ : notMatched++;
  }
  return { graded, notMatched };
}
