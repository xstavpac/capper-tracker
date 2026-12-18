"use server";

import { revalidatePath } from "next/cache";
import { requireAdminOpsAction } from "@/server/admin-gate";
import {
  addPrivateClient,
  extendPrivateClient,
  pausePrivateClient,
  removePrivateClient,
  resumePrivateClient,
  setPrivateClientHistoryFrom,
  type PrivateClientMutation,
} from "@/server/data/private-clients";

// Server actions are public POST endpoints, so each one re-checks the admin gate. Nothing here sends an email or
// touches a user account: adding an email only lists it.
async function done(result: PrivateClientMutation): Promise<PrivateClientMutation> {
  if (result.ok) revalidatePath("/admin/private-clients");
  return result;
}

export async function addPrivateClientAction(email: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  if (typeof email !== "string") return { ok: false, error: "Bad request." };
  return done(await addPrivateClient(email));
}

export async function pausePrivateClientAction(id: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  return done(await pausePrivateClient(String(id)));
}

export async function resumePrivateClientAction(id: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  return done(await resumePrivateClient(String(id)));
}

export async function extendPrivateClientAction(id: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  return done(await extendPrivateClient(String(id)));
}

export async function setPrivateClientHistoryFromAction(id: string, dateKey: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  return done(await setPrivateClientHistoryFrom(String(id), String(dateKey)));
}

export async function removePrivateClientAction(id: string): Promise<PrivateClientMutation> {
  await requireAdminOpsAction();
  return done(await removePrivateClient(String(id)));
}
