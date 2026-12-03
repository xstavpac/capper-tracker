import { prisma } from "@/lib/prisma";
import type { BetType, Period, PickStatus, Prisma } from "@prisma/client";
import { easternDateRange } from "@/lib/dates";
import { recomputeMlpPick, recomputeParlayBetStatus } from "@/server/data/parlay-grading";

export type LegCreateInput = {
  sportId: string;
  leagueId?: string;
  homeTeam: string;
  awayTeam: string;
  betType: BetType;
  betDetail?: string;
  odds: number;
  line: number | null;
  period: Period;
  gameTime: Date;
};

export async function createParlayBet(
  userId: string,
  data: { capperId: string; units: number; notes?: string; legs: LegCreateInput[] }
) {
  const capper = await prisma.capper.findFirst({ where: { id: data.capperId, userId } });
  if (!capper) {
    throw new Error("Capper not found.");
  }

  return prisma.parlayBet.create({
    data: {
      userId,
      capperId: data.capperId,
      units: data.units,
      notes: data.notes,
      // legIndex assigned from array position at creation time - fine for a
      // manually-entered parlay where legs are only ever appended/reordered
      // before submit, never edited after the fact (there's no edit-legs UI).
      legs: {
        create: data.legs.map((leg, i) => ({
          legIndex: i,
          sportId: leg.sportId,
          leagueId: leg.leagueId || null,
          homeTeam: leg.homeTeam,
          awayTeam: leg.awayTeam,
          betType: leg.betType,
          betDetail: leg.betDetail,
          odds: leg.odds,
          line: leg.line,
          period: leg.period,
          gameTime: leg.gameTime,
        })),
      },
    },
    include: { legs: true },
  });
}

// Permanently removes one ParlayBet and, via the schema's
// Leg.onDelete: Cascade, every leg under it. Scoped by id + userId ONLY
// (standing project rule). Individual legs are deliberately never deletable
// on their own - a parlay's stake and effective payout are defined by its
// original leg set, and legIndex is a unique key assigned once at creation;
// removing one leg would leave a malformed bet. The correct fix for a
// mis-entered parlay is to delete the whole thing and re-enter it.
export async function deleteParlayBet(userId: string, parlayBetId: string): Promise<void> {
  const { count } = await prisma.parlayBet.deleteMany({ where: { id: parlayBetId, userId } });
  if (count === 0) {
    throw new Error("Parlay not found.");
  }
}

// Exactly what /picks renders for a parlay card: capper name, sport name per leg, and the leg
// scalars the card and LegStatusButtons read. No full Capper/Sport/League rows (league is never shown).
export const PARLAY_CARD_SELECT = {
  id: true,
  units: true,
  status: true,
  datePosted: true,
  capper: { select: { name: true } },
  legs: {
    select: {
      id: true,
      awayTeam: true,
      homeTeam: true,
      period: true,
      betDetail: true,
      betType: true,
      line: true,
      odds: true,
      status: true,
      sport: { select: { name: true } },
    },
    orderBy: { legIndex: "asc" },
  },
} satisfies Prisma.ParlayBetSelect;

export type ParlayFilters = { capperId?: string; startDateKey?: string; endDateKey?: string };

// PENDING parlays always (any date - an open parlay must not vanish when you navigate days) plus
// parlays posted inside the page's Eastern date range, the same easternDateRange the picks query
// uses. capperId narrows both sets. With no date keys the read is unbounded (full history).
export function parlaysWhere(userId: string, filters: ParlayFilters = {}): Prisma.ParlayBetWhereInput {
  const base: Prisma.ParlayBetWhereInput = { userId, ...(filters.capperId ? { capperId: filters.capperId } : {}) };
  if (!filters.startDateKey || !filters.endDateKey) return base;
  const range = easternDateRange(filters.startDateKey, filters.endDateKey);
  return { ...base, OR: [{ status: "PENDING" }, { datePosted: { gte: range.start, lt: range.end } }] };
}

export async function getParlaysForUser(userId: string, filters: ParlayFilters = {}) {
  return prisma.parlayBet.findMany({
    where: parlaysWhere(userId, filters),
    select: PARLAY_CARD_SELECT,
    orderBy: { datePosted: "desc" },
  });
}

// Manual override for one leg's status - the parlay counterpart of
// updatePickStatus (picks.ts). Unlike a plain Pick, correcting a leg also
// has to trigger a parent recompute afterward: a manual leg correction may
// be exactly the piece of information a still-PENDING parlay was waiting on
// (or, if the parlay already resolved, recomputeParlayBetStatus's own
// PENDING guard makes this a harmless no-op - see its comment).
//
// An MLP pick's leg (pickId - lib/mlp.ts) re-settles the pick whatever its status (recomputeMlpPick "manual"): the MLP
// is in the capper's record, so a corrected leg must correct it. Like updatePickStatus, an original's manual leg grade
// carries to its recipient copies' same leg (by legIndex) while that copy leg is still PENDING.
// Returns the users whose picks changed (dashboard cache invalidation); empty for a ParlayBet leg.
export async function updateLegStatus(userId: string, legId: string, status: PickStatus): Promise<string[]> {
  const leg = await prisma.leg.findFirst({
    where: { id: legId, OR: [{ parlayBet: { userId } }, { pick: { userId } }] },
    select: { id: true, status: true, legIndex: true, parlayBetId: true, pickId: true },
  });
  if (!leg) {
    throw new Error("Leg not found.");
  }

  const wasPending = leg.status === "PENDING";
  await prisma.leg.update({
    where: { id: legId },
    data: {
      status,
      // Same rule as updatePickStatus: a manual grade clears the fuzzy flag so
      // regradeAllFuzzyMatchedLegs can never overwrite it.
      gradedViaFuzzyMatch: false,
      ...(wasPending && status !== "PENDING" ? { gradedAt: new Date() } : {}),
    },
  });

  if (leg.parlayBetId) {
    await recomputeParlayBetStatus(leg.parlayBetId);
    return [];
  }
  if (!leg.pickId) return [];
  const changed = new Set<string>([userId]);
  await recomputeMlpPick(leg.pickId, "manual");
  for (const u of await carryManualLegGradeToCopies(userId, leg.pickId, leg.legIndex, status)) changed.add(u);
  return [...changed];
}

// The MLP counterpart of carryManualGradeToCopies (picks.ts): the same leg of the source pick's recipient copies, while
// that copy leg is still PENDING, gets the same grade, and each copy re-settles. A copy has no copies of its own.
// Reads: the source pick's copy flag, the source user's recipient ids, then those recipients' copies of this pick.
async function carryManualLegGradeToCopies(sourceUserId: string, sourcePickId: string, legIndex: number, status: PickStatus): Promise<string[]> {
  if (status === "PENDING") return [];
  const source = await prisma.pick.findUnique({ where: { id: sourcePickId }, select: { isRecipientCopy: true } });
  if (!source || source.isRecipientCopy) return [];
  const recipients = await prisma.pickRecipient.findMany({ where: { sourceUserId }, select: { recipientUserId: true } });
  if (recipients.length === 0) return [];
  const copies = await prisma.pick.findMany({
    where: { userId: { in: recipients.map((r) => r.recipientUserId) }, isRecipientCopy: true, sourcePickId, betType: "MLP" },
    select: { id: true, userId: true },
  });
  const changed: string[] = [];
  for (const copy of copies) {
    const { count } = await prisma.leg.updateMany({
      where: { pickId: copy.id, legIndex, status: "PENDING" },
      data: { status, gradedViaFuzzyMatch: false, gradedAt: new Date() },
    });
    if (count === 0) continue;
    await recomputeMlpPick(copy.id, "manual");
    changed.push(copy.userId);
  }
  return changed;
}
