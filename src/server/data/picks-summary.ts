// Read-only aggregates for the /picks ledger's summary strip and capper
// records. Both are single grouped queries that return a handful of rows -
// nothing here fetches pick rows to the app (egress: see
// docs/design/picks-by-capper-egress.md).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { easternDateRange } from "@/lib/dates";
import { WIN_UNITS } from "@/server/data/capper-list-aggregates";
import { LIVE_SPORTS, getLiveScoresForSport } from "@/server/data/odds";
import { matchFeedGame, type GameFeedStatus } from "@/lib/pick-display";
import { mirrorScoreGame } from "@/lib/score-orientation";
import { matchGameResult, MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";
import { mergedTimeWindows } from "@/lib/older-picks";
import { recordStatsFromTotals, unitsWonOnBet, type RecordTotals } from "@/server/data/stats";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedUserPickRead, idSetDigest } from "@/server/data/user-pick-caches";
import { getViewerScope, pickReadTags, pickScopeSql, pickScopeWhere, scopeKeyPart } from "@/server/data/viewer-scope";

export type PicksSummaryFilters = {
  capperId?: string;
  sportId?: string;
  status?: string;
  startDateKey: string;
  endDateKey: string;
};

export type PicksSummary = {
  wins: number;
  losses: number;
  pushes: number;
  netUnits: number;
  roi: number;
  // Units staked on decided picks (WIN/LOSS/PUSH) - ROI's denominator.
  unitsRisked: number;
};

function toSummary(t: RecordTotals): PicksSummary {
  const s = recordStatsFromTotals(t);
  return {
    wins: s.wins,
    losses: s.losses,
    pushes: s.pushes,
    netUnits: s.netUnits,
    roi: s.roi,
    unitsRisked: Math.round(t.unitsRisked * 100) / 100,
  };
}

// One grouped query over the same filter set the list uses (minus bet type,
// which is derived from text and can't be expressed in SQL - see
// summarizeLoadedPicks). Same win/loss/push, units and ROI math as /cappers
// (WIN_UNITS + recordStatsFromTotals).
// Cached per user + filter set (user-pick-caches.ts, tag picks:<userId>, 300 s): every filter in the key, dates as
// Eastern day keys. A plain object of numbers: nothing to revive.
export async function getPicksSummary(userId: string, f: PicksSummaryFilters): Promise<PicksSummary> {
  const params = [f.capperId ?? "", f.sportId ?? "", f.status ?? "", f.startDateKey, f.endDateKey].join("|");
  const scope = await getViewerScope(userId);
  return cachedUserPickRead(userId, cacheKeys.picksSummary(userId, params) + scopeKeyPart(scope), () => loadPicksSummary(userId, f), pickReadTags(scope));
}

export async function loadPicksSummary(userId: string, f: PicksSummaryFilters): Promise<PicksSummary> {
  const { start, end } = easternDateRange(f.startDateKey, f.endDateKey);
  const scope = await getViewerScope(userId);
  const rows = await prisma.$queryRaw<
    {
      wins: number;
      losses: number;
      pushes: number;
      unitsWon: number;
      unitsLost: number;
      unitsRisked: number;
    }[]
  >(Prisma.sql`
    SELECT
      (count(*) FILTER (WHERE p.status = 'WIN'))::int AS wins,
      (count(*) FILTER (WHERE p.status = 'LOSS'))::int AS losses,
      (count(*) FILTER (WHERE p.status = 'PUSH'))::int AS pushes,
      COALESCE(sum(${WIN_UNITS}) FILTER (WHERE p.status = 'WIN' AND p.odds <> 0), 0)::float8 AS "unitsWon",
      COALESCE(sum(p.units) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS "unitsLost",
      COALESCE(sum(p.units) FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS "unitsRisked"
    FROM picks p
    WHERE ${pickScopeSql(scope)}
      AND p."gameTime" >= ${start} AND p."gameTime" < ${end}
      ${f.capperId ? Prisma.sql`AND p."capperId" = ${f.capperId}` : Prisma.empty}
      ${f.sportId ? Prisma.sql`AND p."sportId" = ${f.sportId}` : Prisma.empty}
      ${f.status ? Prisma.sql`AND p.status = ${f.status}::"PickStatus"` : Prisma.empty}
  `);
  const r = rows[0];
  if (!r) return { wins: 0, losses: 0, pushes: 0, netUnits: 0, roi: 0, unitsRisked: 0 };
  return toSummary(r);
}

// Same totals computed from rows the page already loaded. Used only when the
// bet-type chip is active: bet type is derived in JS (NRFI/YRFI from text,
// prop market re-parsed from betDetail) so it has no faithful SQL predicate,
// and the rows are already in memory - no extra query, no extra egress.
export function summarizeLoadedPicks(
  picks: { status: string; units: number; odds: number }[]
): PicksSummary {
  const t: RecordTotals = { wins: 0, losses: 0, pushes: 0, unitsWon: 0, unitsLost: 0, unitsRisked: 0 };
  for (const p of picks) {
    if (p.status === "WIN") {
      t.wins++;
      t.unitsRisked += p.units;
      if (p.odds !== 0) t.unitsWon += unitsWonOnBet(p.units, p.odds);
    } else if (p.status === "LOSS") {
      t.losses++;
      t.unitsLost += p.units;
      t.unitsRisked += p.units;
    } else if (p.status === "PUSH") {
      t.pushes++;
      t.unitsRisked += p.units;
    }
  }
  return toSummary(t);
}

// All-time W-L for the cappers on the page, one grouped query. Cached per user + capper set (user-pick-caches.ts, tag
// picks:<userId>, 300 s; the set as an order-insensitive digest). The Data Cache holds JSON, so the entry is the
// [capperId, record] pairs and a NEW Map is built on every call.
export async function getCapperAllTimeRecords(
  userId: string,
  capperIds: string[]
): Promise<Map<string, { wins: number; losses: number }>> {
  if (capperIds.length === 0) return new Map();
  const scope = await getViewerScope(userId);
  const pairs = await cachedUserPickRead(userId, cacheKeys.capperAllTimeRecords(userId, idSetDigest(capperIds)) + scopeKeyPart(scope),
    async () => Array.from((await loadCapperAllTimeRecords(userId, capperIds)).entries()),
    pickReadTags(scope)
  );
  return new Map(pairs.map(([id, rec]) => [id, { ...rec }]));
}

export async function loadCapperAllTimeRecords(
  userId: string,
  capperIds: string[]
): Promise<Map<string, { wins: number; losses: number }>> {
  const out = new Map<string, { wins: number; losses: number }>();
  if (capperIds.length === 0) return out;
  const scope = await getViewerScope(userId);
  const rows = await prisma.pick.groupBy({
    by: ["capperId", "status"],
    where: { AND: [pickScopeWhere(scope), { capperId: { in: capperIds }, status: { in: ["WIN", "LOSS"] } }] },
    _count: { _all: true },
  });
  for (const r of rows) {
    const rec = out.get(r.capperId) ?? { wins: 0, losses: 0 };
    if (r.status === "WIN") rec.wins = r._count._all;
    else rec.losses = r._count._all;
    out.set(r.capperId, rec);
  }
  return out;
}

// Final scores for graded picks AND for ungraded picks whose game has started
// (a match there means the game is final - the ledger shows "Grading"), matched with the same matcher grading uses
// (matchGameResult) so the score shown is always the game the pick graded
// against. One query for the whole page: game_results rows in the picks'
// date span for the sports involved, narrow columns only. Picks with no match
// (ungraded-by-score, manual overrides, unsupported sport) are simply absent.
//
// `span: "pickDays"` (older picks, loadOlderPicksAction) reads only +-2 days
// around each pick's own game instead of the whole span: a page of older picks
// can straddle weeks with nothing logged, and the span would read every game
// in between. The first page keeps the single span read.
export async function getFinalScoresForPicks(
  picks: {
    id: string;
    sportName: string;
    status: string;
    gameTime: Date;
    homeTeam: string;
    awayTeam: string;
    betDetail: string | null;
    gameNumber: number | null;
  }[],
  now: Date,
  opts: { span?: "whole" | "pickDays" } = {}
): Promise<Map<string, { home: number; away: number }>> {
  const out = new Map<string, { home: number; away: number }>();
  const settled = picks.filter(
    (p) => p.status !== "CANCELLED" && (p.status !== "PENDING" || p.gameTime.getTime() <= now.getTime())
  );
  const keyByName = new Map(LIVE_SPORTS.map((s) => [s.label, s.key]));
  const sportKeys = Array.from(new Set(settled.map((p) => keyByName.get(p.sportName)).filter((k): k is string => !!k)));
  if (settled.length === 0 || sportKeys.length === 0) return out;

  const times = settled.map((p) => p.gameTime.getTime());
  const windows = opts.span === "pickDays" ? mergedTimeWindows(times, 2 * 86400000) : null;
  const rows = await prisma.gameResult.findMany({
    where: windows
      ? { sportKey: { in: sportKeys }, OR: windows.map((w) => ({ gameDate: { gte: new Date(w.start), lt: new Date(w.end) } })) }
      : {
          sportKey: { in: sportKeys },
          gameDate: { gte: new Date(Math.min(...times) - 2 * 86400000), lt: new Date(Math.max(...times) + 2 * 86400000) },
        },
    select: { sportKey: true, gameDate: true, homeTeam: true, awayTeam: true, homeScore: true, awayScore: true, gameNumber: true },
  });
  for (const p of settled) {
    const key = keyByName.get(p.sportName);
    if (!key) continue;
    const match = matchGameResult(
      rows.filter((r) => r.sportKey === key),
      p,
      key
    );
    if (match) out.set(p.id, { home: match.game.homeScore, away: match.game.awayScore });
  }
  return out;
}

// The game's own status (preview/live/final) for started, ungraded picks that
// have no final result yet, from the shared live-score cache
// (getLiveScoresForSport: one upstream fetch per sport per ~15s across the
// fleet, no database reads). Only sports that actually have such picks are
// asked. Any feed failure just leaves those picks without a status, so the
// ledger falls back to the time window.
export async function getFeedStatusesForPicks(
  picks: { id: string; sportName: string; homeTeam: string; awayTeam: string; gameTime: Date; gameNumber?: number | null }[],
  now: Date
): Promise<Map<string, { status: GameFeedStatus; score: { home: string; away: string } | null }>> {
  const out = new Map<string, { status: GameFeedStatus; score: { home: string; away: string } | null }>();
  const keyByName = new Map(LIVE_SPORTS.map((s) => [s.label, s.key]));
  const bySport = new Map<string, typeof picks>();
  for (const p of picks) {
    if (p.gameTime.getTime() > now.getTime()) continue;
    const key = keyByName.get(p.sportName);
    if (!key) continue;
    bySport.set(key, [...(bySport.get(key) ?? []), p]);
  }
  await Promise.all(
    Array.from(bySport.entries()).map(async ([key, group]) => {
      try {
        const games = await getLiveScoresForSport(key);
        for (const p of group) {
          const match = matchFeedGame(games, p, MAX_GAME_TIME_DRIFT_MS, key);
          if (!match) continue;
          // In the pick's own home/away, whichever way the feed lists the teams.
          const g = match.orientation === "reversed" ? mirrorScoreGame(match.game) : match.game;
          const home = g.scores?.find((x) => x.name === g.homeTeam)?.score;
          const away = g.scores?.find((x) => x.name === g.awayTeam)?.score;
          out.set(p.id, { status: g.status, score: home !== undefined && away !== undefined ? { home, away } : null });
        }
      } catch (err) {
        console.error("[picks-ledger] live status unavailable for", key, err);
      }
    })
  );
  return out;
}
