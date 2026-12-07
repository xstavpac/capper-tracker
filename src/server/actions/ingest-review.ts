"use server";

import { revalidateTag } from "next/cache";
import { requireUser } from "@/server/auth";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import {
  dismissReviewItem,
  ensureGameChoices,
  resolveReviewItem,
  resolveReviewItemOnGame,
  searchGamesForReviewItem,
  type ReviewSearchGame,
} from "@/server/data/ingest-review";
import { revalidateReviewQueue } from "@/server/data/ingest-review-queue";
import { LIVE_SPORTS, RESOLVABLE_SPORT_KEYS } from "@/server/data/odds";
import { gradeUserPagePicks } from "@/server/data/page-grading";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";

// The review queue's answers. The session user is the only identity used: the data layer filters every query by
// (itemId, userId), so another user's item answers "not found" exactly like a missing one.
export type AnswerResult = { ok: true; pickLabel?: string } | { ok: false; message: string };

// A pick just logged on a game that has already started is graded now when that game is over (the same on-view
// grading /picks runs - its own demand gate and fleet-wide persist throttle), so a pick logged on a Final game shows
// its result right away. Best effort: the pick is saved either way.
async function gradeIfStarted(userId: string, pickId: string): Promise<string | undefined> {
  const pick = await prisma.pick.findFirst({
    where: { id: pickId, userId },
    select: { betDetail: true, awayTeam: true, homeTeam: true, gameTime: true, sport: { select: { name: true } } },
  });
  if (!pick) return undefined;
  const sportKey = LIVE_SPORTS.find((s) => s.label === pick.sport.name)?.key;
  if (sportKey && RESOLVABLE_SPORT_KEYS.includes(sportKey) && pick.gameTime.getTime() <= Date.now()) {
    try {
      const graded = await gradeUserPagePicks(userId, [sportKey]);
      if (graded > 0) {
        revalidateTag(cacheKeys.dashboard(userId));
        revalidateLivePulse(userId);
      }
    } catch {
      // Best effort: the grading cron picks it up.
    }
  }
  return pick.betDetail ?? pick.awayTeam + " @ " + pick.homeTeam;
}

export async function resolveReviewItemAction(itemId: string, choiceId: string): Promise<AnswerResult> {
  const user = await requireUser();
  if (typeof itemId !== "string" || typeof choiceId !== "string") return { ok: false, message: "Bad request." };
  const res = await resolveReviewItem(user.id, itemId, choiceId);
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, pickLabel: await gradeIfStarted(user.id, res.pickId) };
}

export async function dismissReviewItemAction(itemId: string): Promise<AnswerResult> {
  const user = await requireUser();
  if (typeof itemId !== "string") return { ok: false, message: "Bad request." };
  const res = await dismissReviewItem(user.id, itemId);
  if (!res.ok) return { ok: false, message: res.error === "not_pending" ? "This item was already answered." : "No such review item." };
  return { ok: true };
}

// "Other game…" search on a game-choice row.
export async function searchReviewGamesAction(itemId: string, query: string): Promise<ReviewSearchGame[]> {
  const user = await requireUser();
  if (typeof itemId !== "string" || typeof query !== "string") return [];
  return searchGamesForReviewItem(user.id, itemId, query);
}

// Logs a game-choice row's pick on a game picked from that search.
export async function resolveReviewItemOnGameAction(
  itemId: string,
  sportName: string,
  gameId: string,
  side: "HOME" | "AWAY" | null
): Promise<AnswerResult> {
  const user = await requireUser();
  if (typeof itemId !== "string" || typeof sportName !== "string" || typeof gameId !== "string") return { ok: false, message: "Bad request." };
  if (side !== null && side !== "HOME" && side !== "AWAY") return { ok: false, message: "Bad request." };
  const res = await resolveReviewItemOnGame(user.id, itemId, sportName, gameId, side);
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, pickLabel: await gradeIfStarted(user.id, res.pickId) };
}

// The queue asks this once for game rows held before the chips existed (ingest-review.ts ensureGameChoices). Returns
// whether anything was filled in (the client then refreshes to read the chips).
export async function ensureGameChoicesAction(itemIds: string[]): Promise<{ filled: number }> {
  const user = await requireUser();
  if (!Array.isArray(itemIds)) return { filled: 0 };
  const filled = await ensureGameChoices(user.id, itemIds);
  if (filled.length > 0) revalidateReviewQueue(user.id);
  return { filled: filled.length };
}
