import "server-only";
// Admin "Delete account and data": wipes an account that receives the source's picks (a pick recipient or a private
// client), everything it owns, and its Supabase sign-in. Rules in lib/account-deletion.ts.
//
// What goes: the users row, and with it (ON DELETE CASCADE in the schema) its picks and their legs and grade-failure
// rows, cappers, parlays, subscription row, pick-recipient rows, API tokens, imports, review items, snapshots, sent
// parlays, settings and every other per-user row; its private_clients row (deleted explicitly, the FK there is SET
// NULL); and its Supabase Auth user. What stays: private_client_payments rows (money received; their client link is
// set to null, the email stays). The source's own picks are never touched: copies have no foreign key back to them.
//
// Cost: a handful of single-row reads to check the guards, two indexed counts, then two DELETEs in one transaction (the
// private_clients row, then the users row, whose cascades are indexed statements per child table). Nothing is read back
// but row counts, so egress is a few hundred bytes. Only an admin pressing the button runs it.
import { prisma } from "@/lib/prisma";
import { confirmMatches, deletionRefusal } from "@/lib/account-deletion";
import { normalizeClientEmail } from "@/lib/private-client";
import { ADMIN_OPS_CONSOLE_FLAG_KEY } from "@/server/data/feature-flags";
import { bustDirectory } from "@/server/data/private-clients";
import { revalidateUserPickCaches } from "@/server/data/pick-cache-invalidation";
import { isServiceRoleConfigured, serviceRoleClient } from "@/server/supabase-service";

export type AccountDeletionResult =
  | { ok: true; picks: number; cappers: number; accountDeleted: boolean }
  | { ok: false; error: string };

// The deletes run inside one transaction; 8-9k copied picks take a second or two. Room for more.
const TX_OPTIONS = { timeout: 55_000, maxWait: 10_000 };

export async function deleteRecipientAccount(input: { email: string; typed: string; actingUserId: string }): Promise<AccountDeletionResult> {
  const email = normalizeClientEmail(input.email);
  if (!email) return { ok: false, error: "No email given." };
  if (!confirmMatches(input.typed, email)) return { ok: false, error: "Type the account's email exactly to confirm." };

  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, email: true, supabaseId: true } });
  const client = await prisma.privateClient.findFirst({
    where: user ? { OR: [{ email }, { userId: user.id }] } : { email },
    select: { id: true },
  });

  // A listed private client who never made an account: there is nothing to delete but the listing.
  if (!user) {
    if (!client) return { ok: false, error: "No account or private client with that email." };
    await prisma.privateClient.deleteMany({ where: { id: client.id } });
    bustDirectory();
    return { ok: true, picks: 0, cappers: 0, accountDeleted: false };
  }

  const [adminOverride, asSource, asRecipient, subscription] = await Promise.all([
    prisma.featureFlagUserOverride.findFirst({ where: { flagKey: ADMIN_OPS_CONSOLE_FLAG_KEY, userId: user.id, enabled: true }, select: { id: true } }),
    prisma.pickRecipient.findFirst({ where: { sourceUserId: user.id }, select: { id: true } }),
    prisma.pickRecipient.findFirst({ where: { recipientUserId: user.id }, select: { id: true } }),
    prisma.subscription.findUnique({ where: { userId: user.id }, select: { stripeSubscriptionId: true, status: true } }),
  ]);

  const refusal = deletionRefusal({
    email: user.email,
    isActingAdmin: user.id === input.actingUserId,
    isIngestUser: Boolean(process.env.INGEST_USER_ID) && user.id === process.env.INGEST_USER_ID,
    hasAdminAccess: adminOverride !== null,
    isSourceForOthers: asSource !== null,
    isRecipient: asRecipient !== null,
    isPrivateClient: client !== null,
    stripe: subscription ? { subscriptionId: subscription.stripeSubscriptionId, status: subscription.status } : null,
  });
  if (refusal) return { ok: false, error: refusal };

  // Sign-in first. If the database step then fails, pressing the button again finishes it (a missing Auth user
  // counts as already deleted). The other order could leave a sign-in that recreates an empty account.
  if (!isServiceRoleConfigured()) return { ok: false, error: "The Supabase service role key isn't set, so the sign-in can't be removed. Nothing was deleted." };
  let authError: { message: string; status?: number } | null;
  try {
    ({ error: authError } = await serviceRoleClient().auth.admin.deleteUser(user.supabaseId));
  } catch (err) {
    authError = { message: err instanceof Error ? err.message : String(err) };
  }
  if (authError && authError.status !== 404) {
    return { ok: false, error: `Supabase didn't remove the sign-in (${authError.message}). Nothing was deleted.` };
  }

  // Picks and cappers go with the users row (ON DELETE CASCADE), counted first for the admin's confirmation line. No
  // other code path writes them here, so the cache guards' writer lists stay as they are; the account's own cache
  // entries are busted below, and nobody can read them once the account is gone.
  const counts = await prisma.$transaction(async (tx) => {
    const [picks, cappers] = await Promise.all([tx.pick.count({ where: { userId: user.id } }), tx.capper.count({ where: { userId: user.id } })]);
    if (client) await tx.privateClient.deleteMany({ where: { id: client.id } });
    await tx.user.deleteMany({ where: { id: user.id } });
    return { picks, cappers };
  }, TX_OPTIONS);

  bustDirectory();
  revalidateUserPickCaches(user.id);
  return { ok: true, ...counts, accountDeleted: true };
}
