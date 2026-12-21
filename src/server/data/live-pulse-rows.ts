// The Live tab's Picks Pulse rows: the viewer's picks on one slate day, all sports, as the
// live-portfolio rows the /picks page builds (toLivePortfolioRows) - so the Live tab's chart card counts
// match the /picks ledger's live chips.
//
// Egress: ONE statement (picks JOIN sports for the sport name), bounded by user + the slate day's gameTime
// window, cancelled picks left out in SQL. A graded pick (WIN / LOSS / PUSH) counts at its official net, which
// needs only units, odds and status (computeLivePortfolio's settled branch; gameTime keeps hasLiveOrSettled and
// the row honest), so the nine columns only a PENDING pick uses - the settle spec's inputs (betType, betDetail,
// line, period, pickedSide), the feed match's (homeTeam, awayTeam, gameNumber) and the sport - come back NULL for
// it. It runs only on a cache miss: the result is held in the Data Cache under livePulseRows(userId, dayKey),
// TAGGED with livePulseTag(userId, dayKey) - busted when the day's pick set changes or the user's picks are
// graded (live-pulse-invalidation.ts) - with a 15 min TTL as the backstop (pickedSide backfills run outside Next).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDateRange } from "@/lib/dates";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import { cachedByTag } from "@/server/data/cached";
import { toLivePortfolioRows, type LivePortfolioSourcePick } from "@/server/data/live-portfolio-rows";
import { getViewerScope, pickScopeSql, scopeKeyPart, scopeTags, type ViewerScope } from "@/server/data/viewer-scope";

export const LIVE_PULSE_ROWS_TTL_SECONDS = 15 * 60;

// NULL in the nine pending-only columns for a graded pick.
type PulseRowRaw = {
  id: string;
  units: number;
  odds: number;
  status: string;
  gameTime: Date;
  betType: string | null;
  betDetail: string | null;
  line: number | null;
  period: string | null;
  pickedSide: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  gameNumber: number | null;
  sportName: string | null;
};

// The statement, exported so the byte measurement and the tests use exactly this text.
// `scope`: a private client's (viewer-scope.ts); omitted, the user's own picks.
export function livePulseRowsQuery(userId: string, start: Date, end: Date, scope?: ViewerScope) {
  return Prisma.sql`
    SELECT p.id, p.units, p.odds, p.status::text AS status, p."gameTime",
      CASE WHEN p.status = 'PENDING' THEN p."betType"::text END AS "betType",
      CASE WHEN p.status = 'PENDING' THEN p."betDetail" END AS "betDetail",
      CASE WHEN p.status = 'PENDING' THEN p.line END AS line,
      CASE WHEN p.status = 'PENDING' THEN p.period::text END AS period,
      CASE WHEN p.status = 'PENDING' THEN p."pickedSide"::text END AS "pickedSide",
      CASE WHEN p.status = 'PENDING' THEN p."homeTeam" END AS "homeTeam",
      CASE WHEN p.status = 'PENDING' THEN p."awayTeam" END AS "awayTeam",
      CASE WHEN p.status = 'PENDING' THEN p."gameNumber" END AS "gameNumber",
      CASE WHEN p.status = 'PENDING' THEN s.name END AS "sportName"
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE ${scope ? pickScopeSql(scope) : Prisma.sql`p."userId" = ${userId}`} AND p."gameTime" >= ${start} AND p."gameTime" < ${end} AND p.status <> 'CANCELLED'`;
}

async function readLivePulseRows(userId: string, dayKey: string, scope: ViewerScope): Promise<LivePortfolioRow[]> {
  const { start, end } = easternDateRange(dayKey, dayKey);
  const rows = await prisma.$queryRaw<PulseRowRaw[]>(livePulseRowsQuery(userId, start, end, scope));
  const picks = rows.map(
    (r) =>
      ({
        id: r.id,
        units: Number(r.units),
        odds: Number(r.odds),
        // A graded pick's pending-only fields are NULL; toLivePortfolioRows reads none of them for it.
        betType: r.betType ?? "",
        betDetail: r.betDetail,
        line: r.line === null ? null : Number(r.line),
        period: r.period ?? "",
        pickedSide: r.pickedSide,
        homeTeam: r.homeTeam ?? "",
        awayTeam: r.awayTeam ?? "",
        gameTime: new Date(r.gameTime),
        gameNumber: r.gameNumber,
        status: r.status,
        sport: { name: r.sportName ?? "" },
      }) as LivePortfolioSourcePick
  );
  return toLivePortfolioRows(picks);
}

// A private client's entry also carries the source's day tag, so a change to the source's day clears it.
export async function getLivePulseRows(userId: string, dayKey: string): Promise<LivePortfolioRow[]> {
  const scope = await getViewerScope(userId);
  return cachedByTag(
    cacheKeys.livePulseRows(userId, dayKey) + scopeKeyPart(scope),
    LIVE_PULSE_ROWS_TTL_SECONDS,
    () => readLivePulseRows(userId, dayKey, scope),
    scopeTags(scope, (id) => cacheKeys.livePulseTag(id, dayKey))
  );
}
