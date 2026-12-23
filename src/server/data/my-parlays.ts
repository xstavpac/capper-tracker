// My Parlays' reads and writes (SentParlay / SentParlayLeg). The rules live in lib/parlay/my-parlays.ts; this file is
// the I/O. Every query is scoped to the userId the caller took from the session.
//
// Reads:
//   - getMyParlays: the user's tickets + legs sent in the last TICKET_WINDOW_MS (at most MAX_TICKETS_READ), cached
//     per user under cacheKeys.myParlaysTag(userId) and busted only by a save or a delete (revalidateMyParlays).
//   - getLegPickStatuses: SELECT id, status FROM picks WHERE id IN (...) for the legs that take their pick's grade.
//     Never cached with the tickets, so grading never busts the ticket cache.
import { Prisma } from "@prisma/client";
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { cachedByTag } from "@/server/data/cached";
import { getViewerScope, pickScopeWhere, type ViewerScope } from "@/server/data/viewer-scope";
import {
  MAX_TICKETS_READ,
  TICKET_WINDOW_MS,
  buildTicketLegs,
  ownLegIdsToRead,
  pickIdsToRead,
  type PickBetRow,
  type SaveTicketInput,
  type Ticket,
  type TicketMode,
} from "@/lib/parlay/my-parlays";

// A backstop only: the tag is busted on every save and delete.
export const MY_PARLAYS_TTL_SECONDS = 60 * 60;

const LEG_SELECT = {
  id: true,
  legIndex: true,
  pickId: true,
  eventId: true,
  betKey: true,
  leagueName: true,
  homeTeam: true,
  awayTeam: true,
  gameTime: true,
  betType: true,
  period: true,
  betDetail: true,
  line: true,
  odds: true,
  lineAdjusted: true,
  pickedSide: true,
  playerName: true,
  propMarket: true,
} as const;

// The tickets, and the user's highest ticket number ever (the next save is that + 1 - shown before sending).
export type MyParlaysRows = { tickets: Ticket[]; maxNumber: number };

export async function readMyParlays(userId: string, now: Date = new Date()): Promise<MyParlaysRows> {
  const rows = await prisma.sentParlay.findMany({
    where: { userId, sentAt: { gte: new Date(now.getTime() - TICKET_WINDOW_MS) } },
    orderBy: { number: "desc" },
    take: MAX_TICKETS_READ,
    select: { id: true, number: true, sentAt: true, mode: true, legs: { select: LEG_SELECT, orderBy: { legIndex: "asc" } } },
  });
  const tickets = rows.map((r) => ({
    id: r.id,
    number: r.number,
    sentAt: r.sentAt.toISOString(),
    mode: r.mode as TicketMode,
    legs: r.legs.map((l) => ({ ...l, gameTime: l.gameTime.toISOString() })),
  }));
  // Newest first, so the first row is the highest number - unless nothing was sent in the window: then one aggregate.
  const maxNumber = tickets[0]?.number ?? (await prisma.sentParlay.aggregate({ where: { userId }, _max: { number: true } }))._max.number ?? 0;
  return { tickets, maxNumber };
}

export function getMyParlays(userId: string): Promise<MyParlaysRows> {
  return cachedByTag(cacheKeys.myParlaysRows(userId), MY_PARLAYS_TTL_SECONDS, () => readMyParlays(userId), [cacheKeys.myParlaysTag(userId)]);
}

// `scope` is for tests only; production resolves it from the account.
export async function getLegPickStatuses(userId: string, tickets: readonly Ticket[], scope?: ViewerScope): Promise<Record<string, string>> {
  const ids = pickIdsToRead(tickets);
  if (ids.length === 0) return {};
  // A private client under live reads (viewer-scope.ts) may have sent the source's picks as legs: read those too.
  const viewer = scope ?? (await getViewerScope(userId));
  const rows = await prisma.pick.findMany({
    where: viewer.shared ? { AND: [pickScopeWhere(viewer), { id: { in: ids } }] } : { userId, id: { in: ids } },
    select: { id: true, status: true },
  });
  return Object.fromEntries(rows.map((r) => [r.id, r.status]));
}

// The own-graded legs' statuses (lineAdjusted and Hybrid legs, graded by the grade-picks cron): read by leg id, the
// user's own tickets only, like the pick statuses - never cached, so a grade shows without touching the ticket cache.
export async function getLegOwnStatuses(userId: string, tickets: readonly Ticket[]): Promise<Record<string, string>> {
  const ids = ownLegIdsToRead(tickets);
  if (ids.length === 0) return {};
  const rows = await prisma.sentParlayLeg.findMany({ where: { id: { in: ids }, sentParlay: { userId } }, select: { id: true, status: true } });
  return Object.fromEntries(rows.map((r) => [r.id, r.status]));
}

export type MyParlaysData = { tickets: Ticket[]; maxNumber: number; pickStatuses: Record<string, string>; ownStatuses: Record<string, string> };

export async function loadMyParlays(userId: string): Promise<MyParlaysData> {
  const { tickets, maxNumber } = await getMyParlays(userId);
  const [pickStatuses, ownStatuses] = await Promise.all([getLegPickStatuses(userId, tickets), getLegOwnStatuses(userId, tickets)]);
  return { tickets, maxNumber, pickStatuses, ownStatuses };
}

export function revalidateMyParlays(userId: string): void {
  revalidateTag(cacheKeys.myParlaysTag(userId));
}

// The pick legs' own bets, from the user's own rows only (an id that isn't theirs reads nothing).
async function readPickBetRows(userId: string, pickIds: string[]): Promise<Map<string, PickBetRow>> {
  if (pickIds.length === 0) return new Map();
  const rows = await prisma.pick.findMany({
    where: { userId, id: { in: pickIds } },
    select: { id: true, betType: true, period: true, betDetail: true, line: true, pickedSide: true, playerName: true, propMarket: true, homeTeam: true, awayTeam: true },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

const MAX_NUMBER_RETRIES = 3;

// Saves one ticket under the user's next number. null when no leg is left (every pick gone or not the user's).
export async function saveSentParlay(userId: string, input: SaveTicketInput): Promise<{ id: string; number: number } | null> {
  const rows = await readPickBetRows(userId, input.legs.flatMap((l) => (l.kind === "PICK" ? [l.pickId] : [])));
  const legs = buildTicketLegs(input, rows);
  if (!legs) return null;
  const data = legs.map((l, legIndex) => ({
    legIndex,
    pickId: l.pickId,
    eventId: l.eventId,
    betKey: l.betKey,
    leagueName: l.leagueName,
    homeTeam: l.homeTeam,
    awayTeam: l.awayTeam,
    gameTime: new Date(l.gameTime),
    betType: l.betType as Prisma.SentParlayLegCreateWithoutSentParlayInput["betType"],
    period: l.period as Prisma.SentParlayLegCreateWithoutSentParlayInput["period"],
    betDetail: l.betDetail,
    line: l.line,
    odds: l.odds,
    lineAdjusted: l.lineAdjusted,
    pickedSide: l.pickedSide,
    playerName: l.playerName,
    propMarket: l.propMarket as Prisma.SentParlayLegCreateWithoutSentParlayInput["propMarket"],
  }));
  // The next number is max + 1; two saves racing for it collide on (userId, number) and the loser retries.
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const max = await tx.sentParlay.aggregate({ where: { userId }, _max: { number: true } });
        const number = (max._max.number ?? 0) + 1;
        const created = await tx.sentParlay.create({ data: { userId, number, mode: input.mode, legs: { create: data } }, select: { id: true, number: true } });
        return created;
      });
    } catch (err) {
      const clash = err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
      if (!clash || attempt + 1 >= MAX_NUMBER_RETRIES) throw err;
    }
  }
}

// Deletes one of the user's tickets (legs cascade). Filtered by id AND userId: another user's id deletes nothing.
export async function deleteSentParlay(userId: string, id: string): Promise<boolean> {
  const { count } = await prisma.sentParlay.deleteMany({ where: { id, userId } });
  return count === 1;
}

// "Start fresh": deletes every one of the user's parlays, open and settled (legs cascade). The ids are read first,
// scoped to the user, and the delete is by those ids AND the user. The next save is #1 again (max number + 1).
export async function clearSentParlays(userId: string): Promise<number> {
  const rows = await prisma.sentParlay.findMany({ where: { userId }, select: { id: true } });
  if (rows.length === 0) return 0;
  const { count } = await prisma.sentParlay.deleteMany({ where: { userId, id: { in: rows.map((r) => r.id) } } });
  return count;
}
