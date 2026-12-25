"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import {
  createCapper,
  mergeCappers,
  renameCapper,
  deleteCapper,
  dismissDuplicatePair,
  toggleFavoriteCapper,
  type MergeCappersResult,
} from "@/server/data/cappers";
import { revalidateUserPickCaches, revalidateUserStatsPages } from "@/server/data/pick-cache-invalidation";
import { revalidateCapperRoster } from "@/server/data/capper-roster";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";
import type { Source } from "@prisma/client";

// The Dashboard's pick aggregations cache per user and group by capper
// name/id, so any capper change that reassigns, removes, or renames picks'
// capper must bust it by tag (revalidatePath does not evict unstable_cache).
//
// The capper roster (id, name, colorTag, isFavorite) is cached per user under its own tag;
// every one of these changes (create, merge, rename, delete, favorite) changes it. The per-user pick reads (tag
// picks:<userId>) join capper names, colours and isTest on, so they are cleared too.
function revalidatePickStats(userId: string) {
  revalidateUserPickCaches(userId);
  revalidateUserStatsPages(userId);
  revalidateCapperRoster(userId);
}

export type CreateCapperResult =
  | { success: true }
  | { success: false; error: string };

export async function createCapperAction(formData: FormData): Promise<CreateCapperResult> {
  const user = await requireUser();

  const name = (formData.get("name") as string)?.trim();
  const source = formData.get("source") as Source;
  const customSource = (formData.get("customSource") as string)?.trim() || undefined;
  const sportSpecialization = (formData.get("sportSpecialization") as string)?.trim() || undefined;
  const colorTag = (formData.get("colorTag") as string) || undefined;
  const notes = (formData.get("notes") as string)?.trim() || undefined;

  if (!name) {
    return { success: false, error: "Capper name is required." };
  }
  if (!source) {
    return { success: false, error: "Source is required." };
  }

  try {
    await createCapper(user.id, {
      name,
      source,
      customSource,
      sportSpecialization,
      colorTag,
      notes,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }

  // A new capper changes the cached roster and /cappers bundle (capper count,
  // new-this-month, the merge tool's list) even with no picks yet.
  revalidatePickStats(user.id);
  revalidatePath("/cappers");
  revalidatePath("/dashboard");
  return { success: true };
}

export type MergeCappersActionResult =
  | ({ success: true } & MergeCappersResult)
  | { success: false; error: string };

// Reassigns every pick from the duplicate capper to the primary one (dropping
// the copy of any bet both cappers held), then removes the duplicate - see mergeCappers (server/data/cappers.ts) for the
// reassign-before-delete ordering and why it matters. Never called
// automatically; the Cappers page UI always shows a preview and requires an
// explicit confirm click first.
const MERGE_USER_ERRORS = new Set(["Can't merge a capper into itself.", "One or both cappers weren't found."]);

export async function mergeCappersAction(primaryId: string, duplicateId: string): Promise<MergeCappersActionResult> {
  const user = await requireUser();

  try {
    const result = await mergeCappers(user.id, primaryId, duplicateId);
    revalidatePickStats(user.id);
    for (const id of result.recipientUserIds) revalidatePickStats(id);
    if (result.duplicatesRemoved > 0) {
      revalidateLivePulse(user.id);
      for (const id of result.recipientUserIds) revalidateLivePulse(id);
    }
    revalidatePath("/cappers");
    revalidatePath("/cappers/[capperId]", "page");
    revalidatePath("/dashboard");
    revalidatePath("/picks");
    return { success: true, ...result };
  } catch (err) {
    // The two checks mergeCappers makes itself carry a readable message; anything else (a database error) is logged
    // and replaced by one short line - the transaction rolled back, so nothing changed.
    const message = err instanceof Error ? err.message : "";
    if (MERGE_USER_ERRORS.has(message)) return { success: false, error: message };
    console.error("mergeCappersAction failed", err);
    return { success: false, error: "The merge didn't go through and nothing was changed. Please try again." };
  }
}

export type RenameCapperResult = { success: true } | { success: false; error: string };

// Plain rename only - never infers a merge from a name collision with
// another of the user's cappers. Merge is always a separate, explicit
// action (mergeCappersAction) the user opts into from the profile page's
// "Merge into existing capper" picker, not something this action decides on
// their behalf based on what they typed.
export async function renameCapperAction(capperId: string, name: string): Promise<RenameCapperResult> {
  const user = await requireUser();

  try {
    await renameCapper(user.id, capperId, name);
    // Reports groups by capper name; the dashboard's recent-picks list shows it.
    revalidatePickStats(user.id);
    revalidatePath("/cappers");
    revalidatePath("/cappers/[capperId]", "page");
    revalidatePath("/dashboard");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }

  return { success: true };
}

export type DeleteCapperResult =
  | { success: true; deletedPickCount: number }
  | { success: false; error: string };

// Permanently removes the capper and (via schema cascade) every pick/parlay
// leg tied to it - meant for junk/parser-misfire records with no real track
// record worth keeping, not a soft-delete. The caller (the profile page's
// confirmation dialog) is responsible for showing the pick count and getting
// an explicit confirm before this is ever called.
export async function deleteCapperAction(capperId: string): Promise<DeleteCapperResult> {
  const user = await requireUser();

  try {
    const result = await deleteCapper(user.id, capperId);
    revalidatePickStats(user.id);
    // The capper's picks go with it (Pick.onDelete: Cascade): the Picks Pulse set changes when any did.
    if (result.deletedPickCount > 0) revalidateLivePulse(user.id);
    revalidatePath("/cappers");
    revalidatePath("/dashboard");
    return { success: true, ...result };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }
}

export type ToggleFavoriteCapperResult =
  | { success: true; isFavorite: boolean }
  | { success: false; error: string };

// Toggles Capper.isFavorite - no confirmation, meant to feel instant. Revalidates
// /cappers (the Favorites section and the star's own state both live there);
// the capper detail page doesn't show favorite status, so no need to revalidate
// it too. Also busts the dashboard tag: the cached capper panels are built in
// roster order (favorites first), which breaks ties between equally-ranked
// cappers, so a toggle can reorder them.
export async function toggleFavoriteCapperAction(capperId: string): Promise<ToggleFavoriteCapperResult> {
  const user = await requireUser();

  try {
    const isFavorite = await toggleFavoriteCapper(user.id, capperId);
    revalidatePickStats(user.id);
    revalidatePath("/cappers");
    return { success: true, isFavorite };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }
}

export type DismissDuplicatePairResult = { success: true } | { success: false; error: string };

// Persists "not a duplicate" (see dismissDuplicatePair, server/data/cappers.ts)
// so the pair no longer resurfaces on refresh/revisit/re-scan. Never deletes
// or modifies either capper - purely an exclusion record for future scans.
export async function dismissDuplicatePairAction(capperIdA: string, capperIdB: string): Promise<DismissDuplicatePairResult> {
  const user = await requireUser();

  try {
    await dismissDuplicatePair(user.id, capperIdA, capperIdB);
    revalidatePath("/cappers");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Something went wrong.";
    return { success: false, error: message };
  }

  return { success: true };
}
