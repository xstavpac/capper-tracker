// Rules for the admin "Delete account and data" action (server/data/account-deletion.ts does the reads and deletes).
// Pure, so the refusals are tested without a database (account-deletion-acceptance-test.ts).
import { normalizeClientEmail, PRIVATE_CLIENT_SOURCE_EMAIL } from "@/lib/private-client";

// Stripe statuses that mean a subscription can still charge or is still owed. Anything else (canceled,
// incomplete_expired) is over. Deleting an account with a live one would leave Stripe billing someone with no account.
const LIVE_STRIPE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

export type DeletionFacts = {
  email: string; // the target account's email
  isActingAdmin: boolean; // the admin pressing the button
  isIngestUser: boolean; // the Telegram ingest account (INGEST_USER_ID)
  hasAdminAccess: boolean; // an enabled admin-console override
  isSourceForOthers: boolean; // other accounts receive this account's picks
  isRecipient: boolean; // receives someone's picks (any status)
  isPrivateClient: boolean; // listed on /admin/private-clients
  stripe: { subscriptionId: string | null; status: string } | null;
};

export function confirmMatches(typed: string, email: string): boolean {
  const t = normalizeClientEmail(typed);
  return t !== "" && t === normalizeClientEmail(email);
}

export function hasLiveStripeSubscription(stripe: DeletionFacts["stripe"]): boolean {
  return Boolean(stripe?.subscriptionId) && LIVE_STRIPE_STATUSES.has((stripe?.status ?? "").toLowerCase());
}

// Why this account may not be deleted, or null when it may. Checked in this order; the first reason wins.
export function deletionRefusal(f: DeletionFacts): string | null {
  if (normalizeClientEmail(f.email) === PRIVATE_CLIENT_SOURCE_EMAIL) return "That's your own account, the one whose picks are sent out. It can't be deleted here.";
  if (f.isActingAdmin) return "You can't delete the account you're signed in with.";
  if (f.isIngestUser) return "That's the Telegram ingest account. It can't be deleted here.";
  if (f.hasAdminAccess) return "That account has admin access. It can't be deleted here.";
  if (f.isSourceForOthers) return "Other accounts receive this account's picks. Remove those recipients first.";
  if (!f.isRecipient && !f.isPrivateClient) return "Only accounts that receive your picks (pick recipients or private clients) can be deleted here.";
  if (hasLiveStripeSubscription(f.stripe)) return "That account has a live Stripe subscription. Cancel it in Stripe first, then delete the account.";
  return null;
}
