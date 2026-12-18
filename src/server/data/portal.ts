// The private client portal's reads (rules in lib/portal.ts). Read-only, and shared by every client.
//
// Egress: clients never get a query of their own. Both reads below are cached once for the SOURCE account and
// carry its dashboard tag, so the existing pick writes and grading passes (revalidateUserPickCaches) refresh them,
// and the 300 s TTL covers anything else:
//   - the daily rollup: one small row per Eastern day the source account has picks on (about 130 rows today),
//     summed in SQL; each client's record is summed from it in JS (portalTotalsFrom).
//   - one day's picks: the few fields a pick row shows, for one Eastern day, fetched only when some client opens
//     that day, then served from the cache to every other client.
// Capper names are never selected, so they can't reach a client.
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import { addDaysToDateKey, easternDayStart } from "@/lib/dates";
import { WIN_UNITS, ORDER } from "@/server/data/capper-list-aggregates";
import { PRIVATE_CLIENT_SOURCE_EMAIL } from "@/lib/private-client";
import type { PortalDayRow } from "@/lib/portal";

const PORTAL_CACHE_SECONDS = 300;
// A day's pick list is capped so one unusual day can't make a large read.
export const PORTAL_DAY_PICK_LIMIT = 1000;

// The source account's user id: one tiny cached lookup (an id never changes).
export async function getPortalSourceUserId(): Promise<string | null> {
  return cachedByTag("portal-source-user:v1", 86400, async () => {
    const row = await prisma.user.findFirst({
      where: { email: { equals: PRIVATE_CLIENT_SOURCE_EMAIL, mode: "insensitive" } },
      select: { id: true },
    });
    return row?.id ?? null;
  });
}

// Shared by both reads: the source account's own picks, never a test capper's and never a recipient copy.
function sourcePicksWhere(userId: string): Prisma.Sql {
  return Prisma.sql`p."userId" = ${userId} AND NOT p."isRecipientCopy" AND NOT c."isTest" AND p.status <> 'CANCELLED'`;
}

const EASTERN_DAY = Prisma.sql`to_char((p."gameTime" AT TIME ZONE 'UTC') AT TIME ZONE 'America/New_York', 'YYYY-MM-DD')`;

type RollupDbRow = { day: string; wins: number; losses: number; pushes: number; pending: number; unitsWon: number; unitsLost: number; unitsRisked: number };

// fromKey: the earliest history start of any client (portalRollupFromKey), so the read covers only days some client
// can see. It is part of the cache key, so every client with a later start shares the same entry.
export async function getPortalDailyRollup(userId: string, fromKey: string): Promise<PortalDayRow[]> {
  return cachedByTag(
    `portal-daily:v1:${userId}:${fromKey}`,
    PORTAL_CACHE_SECONDS,
    async () => {
      // float8 throughout, the same per-pick unit math as the dashboard (WIN_UNITS; a 0-odds win counts 0).
      const rows = await prisma.$queryRaw<RollupDbRow[]>(Prisma.sql`
        SELECT ${EASTERN_DAY} AS day,
               count(*) FILTER (WHERE p.status = 'WIN')::int AS wins,
               count(*) FILTER (WHERE p.status = 'LOSS')::int AS losses,
               count(*) FILTER (WHERE p.status = 'PUSH')::int AS pushes,
               count(*) FILTER (WHERE p.status = 'PENDING')::int AS pending,
               COALESCE(sum(COALESCE(${WIN_UNITS}, 0::float8)) FILTER (WHERE p.status = 'WIN'), 0)::float8 AS "unitsWon",
               COALESCE(sum(p.units::float8) FILTER (WHERE p.status = 'LOSS'), 0)::float8 AS "unitsLost",
               COALESCE(sum(p.units::float8) FILTER (WHERE p.status IN ('WIN', 'LOSS', 'PUSH')), 0)::float8 AS "unitsRisked"
        FROM picks p
        JOIN cappers c ON c.id = p."capperId"
        WHERE ${sourcePicksWhere(userId)} AND p."gameTime" >= ${easternDayStart(fromKey).toISOString()}::timestamp
        GROUP BY 1
        ORDER BY 1
      `);
      return rows.map((r) => ({
        day: r.day,
        wins: Number(r.wins),
        losses: Number(r.losses),
        pushes: Number(r.pushes),
        pending: Number(r.pending),
        unitsWon: Number(r.unitsWon),
        unitsLost: Number(r.unitsLost),
        unitsRisked: Number(r.unitsRisked),
      }));
    },
    [cacheKeys.dashboard(userId)]
  );
}

// One pick as the portal shows it. gameTime travels as ms (the Data Cache stores JSON).
export type PortalPick = {
  id: string;
  gameTimeMs: number;
  sportName: string;
  homeTeam: string;
  awayTeam: string;
  betType: string;
  betDetail: string | null;
  line: number | null;
  period: string;
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  category: string | null;
  odds: number;
  units: number;
  status: string;
};

type DayPickDbRow = Omit<PortalPick, "gameTimeMs"> & { gameTimeMs: bigint | number };

export async function getPortalDayPicks(userId: string, dayKey: string): Promise<PortalPick[]> {
  return cachedByTag(
    `portal-day:v1:${userId}:${dayKey}`,
    PORTAL_CACHE_SECONDS,
    async () => {
      const start = easternDayStart(dayKey);
      const end = easternDayStart(addDaysToDateKey(dayKey, 1));
      const rows = await prisma.$queryRaw<DayPickDbRow[]>(Prisma.sql`
        SELECT p.id AS "id",
               round(extract(epoch FROM p."gameTime") * 1000)::bigint AS "gameTimeMs",
               s.name AS "sportName", p."homeTeam" AS "homeTeam", p."awayTeam" AS "awayTeam",
               p."betType"::text AS "betType", p."betDetail" AS "betDetail", p.line AS "line",
               p.period::text AS "period", p."pickedSide"::text AS "pickedSide", p.category AS "category",
               p.odds AS "odds", p.units AS "units", p.status::text AS "status"
        FROM picks p
        JOIN cappers c ON c.id = p."capperId"
        JOIN sports s ON s.id = p."sportId"
        WHERE ${sourcePicksWhere(userId)}
          AND p."gameTime" >= ${start.toISOString()}::timestamp AND p."gameTime" < ${end.toISOString()}::timestamp
        ORDER BY ${ORDER}
        LIMIT ${PORTAL_DAY_PICK_LIMIT}::int
      `);
      return rows.map((r) => ({ ...r, gameTimeMs: Number(r.gameTimeMs), line: r.line === null ? null : Number(r.line), units: Number(r.units) }));
    },
    [cacheKeys.dashboard(userId)]
  );
}
