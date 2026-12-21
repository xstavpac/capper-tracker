// Admin "Delete account and data" rules (lib/account-deletion.ts): the typed-email confirm and every refusal.
// Pure, no DB.
//   npx tsx src/lib/account-deletion-acceptance-test.ts
import { confirmMatches, deletionRefusal, hasLiveStripeSubscription, type DeletionFacts } from "@/lib/account-deletion";
import { PRIVATE_CLIENT_SOURCE_EMAIL } from "@/lib/private-client";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const base: DeletionFacts = {
  email: "test@example.com",
  isActingAdmin: false,
  isIngestUser: false,
  hasAdminAccess: false,
  isSourceForOthers: false,
  isRecipient: true,
  isPrivateClient: false,
  stripe: { subscriptionId: null, status: "active" },
};
const refused = (over: Partial<DeletionFacts>) => deletionRefusal({ ...base, ...over }) !== null;

// confirm
expect("confirm: exact match", confirmMatches("test@example.com", "test@example.com"), true);
expect("confirm: case and spaces ignored", confirmMatches("  Test@Example.COM ", "test@example.com"), true);
expect("confirm: different email", confirmMatches("other@example.com", "test@example.com"), false);
expect("confirm: empty never matches", confirmMatches("", ""), false);
expect("confirm: partial", confirmMatches("test@example", "test@example.com"), false);

// allowed
expect("recipient with free plan: allowed", deletionRefusal(base), null);
expect("private client only: allowed", deletionRefusal({ ...base, isRecipient: false, isPrivateClient: true }), null);
expect("no subscription row: allowed", deletionRefusal({ ...base, stripe: null }), null);
expect("canceled Stripe sub: allowed", deletionRefusal({ ...base, stripe: { subscriptionId: "sub_1", status: "canceled" } }), null);
expect("expired Stripe sub: allowed", deletionRefusal({ ...base, stripe: { subscriptionId: "sub_1", status: "incomplete_expired" } }), null);

// refused
expect("source account refused", refused({ email: PRIVATE_CLIENT_SOURCE_EMAIL }), true);
expect("source account refused in any case", refused({ email: PRIVATE_CLIENT_SOURCE_EMAIL.toUpperCase() }), true);
expect("acting admin refused", refused({ isActingAdmin: true }), true);
expect("ingest user refused", refused({ isIngestUser: true }), true);
expect("admin override refused", refused({ hasAdminAccess: true }), true);
expect("source for others refused", refused({ isSourceForOthers: true }), true);
expect("ordinary member (not recipient, not client) refused", refused({ isRecipient: false, isPrivateClient: false }), true);
for (const status of ["active", "trialing", "past_due", "unpaid", "incomplete", "paused", "ACTIVE"]) {
  expect(`live Stripe sub (${status}) refused`, refused({ stripe: { subscriptionId: "sub_1", status } }), true);
}
expect("live status without a Stripe id is not live", hasLiveStripeSubscription({ subscriptionId: null, status: "active" }), false);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nAccount deletion checks passed.");
