"use server";

// The Catalog Import "Set up my bot" drawer. Session-authenticated; every action works on the signed-in user's own
// tokens and picks only. Each one runs on a press in the drawer, never on a timer. See src/server/data/bot-setup.ts.
import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import { revalidateUserPickCaches, revalidateUserStatsPages } from "@/server/data/pick-cache-invalidation";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";
import { revalidateCapperRoster } from "@/server/data/capper-roster";
import {
  getBotTestLine,
  getLatestBotSubmission,
  removeBotTestPickForUser,
  type LatestBotSubmission,
  type RemoveBotTestPickResult,
} from "@/server/data/bot-setup";
import type { BotTestLine } from "@/lib/bot-test-line";

export async function loadBotTestLine(): Promise<BotTestLine> {
  await requireUser();
  return getBotTestLine();
}

// `sinceIso` is when the user started the check (the drawer's own clock), capped to the last day.
export async function checkForBotPick(sinceIso: string): Promise<LatestBotSubmission | null> {
  const user = await requireUser();
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const parsed = Date.parse(sinceIso);
  const since = new Date(Number.isFinite(parsed) ? Math.max(parsed, dayAgo) : dayAgo);
  return getLatestBotSubmission(user.id, since);
}

export async function removeBotTestPick(pickId: string): Promise<RemoveBotTestPickResult> {
  const user = await requireUser();
  if (typeof pickId !== "string" || pickId.length === 0 || pickId.length > 64) return { ok: false, error: "not_found" };
  const result = await removeBotTestPickForUser(user.id, pickId);
  if (!result.ok) return result;
  revalidateUserPickCaches(user.id);
  revalidateUserStatsPages(user.id);
  revalidateLivePulse(user.id);
  if (result.removedCapper) revalidateCapperRoster(user.id);
  revalidatePath("/picks");
  revalidatePath("/picks/pending");
  revalidatePath("/picks/import");
  revalidatePath("/dashboard");
  revalidatePath("/cappers");
  revalidatePath("/cappers/[capperId]", "page");
  revalidatePath("/live/[gameId]", "page");
  return result;
}
