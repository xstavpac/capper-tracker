// The Live tab's Picks Pulse rows: the viewer's picks on one slate day, all sports, as the
// live-portfolio rows the /picks page builds (toLivePortfolioRows) - so the banner's line is the
// Momentum card's Live series.
//
// Egress: ONE statement (picks JOIN sports for the sport name), 14 narrow columns, bounded by
// user + the slate day's gameTime window, cancelled picks left out in SQL. It runs only on a cache
// miss: the result is held in the Data Cache under livePulseRows(userId, dayKey), TAGGED with
// dashboard(userId) - the tag every pick write and grading pass already revalidates
// (docs/cache-invalidation-contract.md) - with a 60 s TTL as the backstop for a missed bust.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { easternDateRange } from "@/lib/dates";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import { cachedByTag } from "@/server/data/cached";
import { toLivePortfolioRows, type LivePortfolioSourcePick } from "@/server/data/live-portfolio-rows";

export const LIVE_PULSE_ROWS_TTL_SECONDS = 60;

type PulseRowRaw = {
  id: string;
  units: number;
  odds: number;
  betType: string;
  betDetail: string | null;
  line: number | null;
  period: string;
  pickedSide: string | null;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  gameNumber: number | null;
  status: string;
  sportName: string;
};

// The statement, exported so the byte measurement and the tests use exactly this text.
export function livePulseRowsQuery(userId: string, start: Date, end: Date) {
  return Prisma.sql`
    SELECT p.id, p.units, p.odds, p."betType"::text AS "betType", p."betDetail", p.line, p.period::text AS period,
      p."pickedSide"::text AS "pickedSide", p."homeTeam", p."awayTeam", p."gameTime", p."gameNumber", p.status::text AS status,
      s.name AS "sportName"
    FROM picks p
    JOIN sports s ON s.id = p."sportId"
    WHERE p."userId" = ${userId} AND p."gameTime" >= ${start} AND p."gameTime" < ${end} AND p.status <> 'CANCELLED'`;
}

async function readLivePulseRows(userId: string, dayKey: string): Promise<LivePortfolioRow[]> {
  const { start, end } = easternDateRange(dayKey, dayKey);
  const rows = await prisma.$queryRaw<PulseRowRaw[]>(livePulseRowsQuery(userId, start, end));
  const picks = rows.map(
    (r) =>
      ({
        id: r.id,
        units: Number(r.units),
        odds: Number(r.odds),
        betType: r.betType,
        betDetail: r.betDetail,
        line: r.line === null ? null : Number(r.line),
        period: r.period,
        pickedSide: r.pickedSide,
        homeTeam: r.homeTeam,
        awayTeam: r.awayTeam,
        gameTime: new Date(r.gameTime),
        gameNumber: r.gameNumber,
        status: r.status,
        sport: { name: r.sportName },
      }) as LivePortfolioSourcePick
  );
  return toLivePortfolioRows(picks);
}

export function getLivePulseRows(userId: string, dayKey: string): Promise<LivePortfolioRow[]> {
  return cachedByTag(
    cacheKeys.livePulseRows(userId, dayKey),
    LIVE_PULSE_ROWS_TTL_SECONDS,
    () => readLivePulseRows(userId, dayKey),
    [cacheKeys.dashboard(userId)]
  );
}
