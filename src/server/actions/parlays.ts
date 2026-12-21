"use server";

import { revalidatePath } from "next/cache";
import { revalidateUserPickCaches, revalidateUserStatsPages } from "@/server/data/pick-cache-invalidation";
import { requireUser } from "@/server/auth";
import { updateLegStatus, deleteParlayBet } from "@/server/data/parlays";
import { revalidateLivePulseAfterGrading } from "@/server/data/live-pulse-invalidation";
import type { PickStatus } from "@prisma/client";

export type ParlayActionResult = { success: true } | { success: false; error: string };

// No createParlayAction here - unlike the Aug 18 manual-parlay build this
// replaces, ParlayBet rows are only ever created by the bet-slip "Import as parlay"
// path (see bulkImportParlaysAction, server/actions/bulk-picks.ts) - never by an MLP, which is one pick (lib/mlp.ts) -
// which calls createParlayBet (server/data/parlays.ts) directly with
// already-resolved leg data - there is no manual entry form to validate
// against.

export async function updateLegStatusAction(legId: string, status: PickStatus): Promise<ParlayActionResult> {
  const user = await requireUser();

  let changedUserIds: string[];
  try {
    changedUserIds = await updateLegStatus(user.id, legId, status);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }

  // An MLP leg re-settles a pick (and maybe recipient copies): their dashboard stats change.
  revalidateUserPickCaches(changedUserIds);
  // A hand-set leg status is the user's own edit: the stats pages show it on the next load (cacheKeys.statsPages).
  revalidateUserStatsPages(changedUserIds);
  // ...and the Live tab's Picks Pulse counts, which read the pick's stored status.
  revalidateLivePulseAfterGrading(changedUserIds);
  revalidatePath("/picks");
  revalidatePath("/dashboard");
  if (changedUserIds.length > 0) {
    revalidatePath("/cappers");
    revalidatePath("/cappers/[capperId]", "page");
  }
  return { success: true };
}

// Deletes a whole parlay (legs cascade). No revalidateTag for the
// dashboard cache here - it reads only Pick rows, which a parlay deletion
// never touches.
export async function deleteParlayAction(parlayBetId: string): Promise<ParlayActionResult> {
  const user = await requireUser();

  try {
    await deleteParlayBet(user.id, parlayBetId);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }

  revalidatePath("/picks");
  revalidatePath("/dashboard");
  return { success: true };
}
