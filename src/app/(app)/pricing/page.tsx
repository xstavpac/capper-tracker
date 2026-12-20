import { requireUser } from "@/server/auth";
import { getEntitlementsForUser } from "@/server/data/subscriptions";
import { PricingCards } from "@/components/billing/pricing-cards";
import { redirect } from "next/navigation";
import { MEMBERSHIP_PATH } from "@/lib/private-client";

export default async function PricingPage({
  searchParams,
}: {
  searchParams: { checkout?: string };
}) {
  const user = await requireUser();
  const entitlements = await getEntitlementsForUser(user.id);
  // A private client's plan is their membership ($50 / 30 days), not a Stripe plan.
  if (entitlements.privateClient) redirect(MEMBERSHIP_PATH);
  // Only a test-mode key (sk_test_...) gets the "no real charges" line, so
  // going live is an env var change with no code change.
  const testMode = process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") ?? false;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Plans &amp; billing</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {testMode
            ? "Test mode - no real charges. Upgrades use Stripe Checkout."
            : "Upgrades use Stripe Checkout. Cancel anytime from Settings."}
        </p>
      </div>

      <PricingCards currentTier={entitlements.tier} checkoutStatus={searchParams.checkout} />
    </div>
  );
}
