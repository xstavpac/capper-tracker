"use server";

import { revalidatePath } from "next/cache";
import { requireAdminOpsAction } from "@/server/admin-gate";
import { deleteLearnedTeamAlias } from "@/server/data/learned-team-aliases";

// The admin list's Delete button (a plain form post). Server actions are public POST endpoints, so the gate runs here.
// Deletes one row by its id only.
export async function deleteLearnedTeamAliasAction(formData: FormData): Promise<void> {
  await requireAdminOpsAction();
  const id = formData.get("id");
  if (typeof id !== "string" || !id) return;
  await deleteLearnedTeamAlias(id);
  revalidatePath("/admin/imports/learned-aliases");
}
