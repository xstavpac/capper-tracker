// The Catalog Import automation banner and its Set up my bot drawer. Every read here is small and on demand:
//   - getBotBannerStatus: the page's one read - the user's active tokens' lastUsedAt (at most 5 rows, one column).
//   - getBotTestLine: only when the drawer opens - the stored schedule, from the shared Data Cache.
//   - getLatestBotSubmission: only when the user presses "Check for my pick" - one row. No polling.
//   - removeBotTestPick: only on "Remove test pick".
import { prisma } from "@/lib/prisma";
import { MAX_ACTIVE_API_TOKENS } from "@/server/data/api-tokens";
import { getStoredSchedule } from "@/server/data/schedule-store";
import { deletePick } from "@/server/data/picks";
import { deleteCapper } from "@/server/data/cappers";
import { isApiPickResult } from "@/lib/api-pick-result";
import { botBannerState, type BotBannerState } from "@/lib/bot-banner-status";
import { BOT_TEST_CAPPER, BOT_TEST_LEAGUES, botTestLine, type BotTestLine } from "@/lib/bot-test-line";

export type BotBannerStatus = { state: BotBannerState; lastUsedAt: Date | null };

export async function getBotBannerStatus(userId: string, nowMs = Date.now()): Promise<BotBannerStatus> {
  const tokens = await prisma.apiToken.findMany({
    where: { userId, revokedAt: null },
    select: { lastUsedAt: true },
    take: MAX_ACTIVE_API_TOKENS,
  });
  return botBannerState(tokens, nowMs);
}

export async function getBotTestLine(now = new Date()): Promise<BotTestLine> {
  const byLeague = await Promise.all(
    BOT_TEST_LEAGUES.map(async ({ sportKey, code }) => {
      try {
        return { code, rows: await getStoredSchedule(sportKey, now) };
      } catch {
        return { code, rows: [] };
      }
    })
  );
  return botTestLine(byLeague, now.getTime());
}

export type LatestBotSubmission = {
  status: "ACCEPTED" | "NEEDS_REVIEW" | "REJECTED" | "DISMISSED";
  capper: string | null;
  pickId: string | null;
  reason: string | null;
  // From the stored per-pick result, when the pick was accepted.
  summary: { league: string; away: string | null; home: string | null; market: string; line: number | null; odds: number } | null;
  createdAt: Date;
  isTestPick: boolean;
};

// The newest pick any of the user's tokens sent since `since` (the moment the drawer's check started).
export async function getLatestBotSubmission(userId: string, since: Date): Promise<LatestBotSubmission | null> {
  const row = await prisma.apiPickSubmission.findFirst({
    where: { token: { userId }, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    select: { status: true, pickId: true, reason: true, result: true, createdAt: true },
  });
  if (!row) return null;
  // The capper name comes from the saved pick (one small row), not the batch text, which can be large.
  const capper = row.pickId
    ? ((await prisma.pick.findFirst({ where: { id: row.pickId, userId }, select: { capper: { select: { name: true } } } }))?.capper.name ?? null)
    : null;
  let summary: LatestBotSubmission["summary"] = null;
  if (isApiPickResult(row.result) && row.result.status === "accepted") {
    const p = row.result.pick;
    summary = { league: p.league, away: p.game?.away ?? null, home: p.game?.home ?? null, market: p.market, line: p.line ?? null, odds: p.odds };
  }
  return {
    status: row.status,
    capper,
    pickId: row.pickId,
    reason: row.reason,
    summary,
    createdAt: row.createdAt,
    isTestPick: capper === BOT_TEST_CAPPER,
  };
}

export type RemoveBotTestPickResult = { ok: true; removedCapper: boolean } | { ok: false; error: "not_found" };

// Removes a pick only if it is one of this user's bot test picks: sent through one of their own tokens, saved under
// the capper "Bot test". The capper goes too once it has no picks left.
export async function removeBotTestPickForUser(userId: string, pickId: string): Promise<RemoveBotTestPickResult> {
  const sent = await prisma.apiPickSubmission.findFirst({
    where: { pickId, token: { userId } },
    select: { id: true },
  });
  if (!sent) return { ok: false, error: "not_found" };
  const pick = await prisma.pick.findFirst({
    where: { id: pickId, userId, capper: { name: BOT_TEST_CAPPER } },
    select: { capperId: true },
  });
  if (!pick) return { ok: false, error: "not_found" };
  await deletePick(userId, pickId);
  // The pick's capper is the Bot test capper (checked above); it goes once it has no picks left.
  const left = await prisma.pick.count({ where: { userId, capperId: pick.capperId } });
  if (left > 0) return { ok: true, removedCapper: false };
  await deleteCapper(userId, pick.capperId);
  return { ok: true, removedCapper: true };
}
