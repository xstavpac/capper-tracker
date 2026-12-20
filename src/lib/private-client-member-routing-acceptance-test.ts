// Private clients are full members: where they land, what they can use, and where the old portal went. Source checks
// (pure, no database); the access rules themselves are in private-client-acceptance-test.ts, and the entitlement
// lookup was verified against a throwaway local Postgres before merge.
//
// Run with:  npx tsx src/lib/private-client-member-routing-acceptance-test.ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

let failures = 0;
function check(label: string, pass: boolean) {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}`);
  if (!pass) failures++;
}
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const appLayout = read("src/app/(app)/layout.tsx");
check("the member site sends a listed client through clientRedirect", /const to = clientRedirect\(client, now\);\s*if \(to\) redirect\(to\);/.test(appLayout));
check("...and no longer sends anyone to the portal", !appLayout.includes("PORTAL_PATH") && !appLayout.includes("belongsInPortal"));
check("...the source account is never treated as a client", appLayout.includes("isPrivateClientEmail(user.email, true)"));
check("...an active client gets the renew notice near the end", appLayout.includes("clientDaysLeft <= PRIVATE_CLIENT_RENEW_NOTICE_DAYS"));
check("...and the Membership menu row", appLayout.includes("privateClient={client !== null}"));
check("the header menu shows Membership for a client", read("src/components/layout/header-menu.tsx").includes(`href="/membership"`));

const welcome = read("src/app/(client)/welcome/page.tsx");
check("the setup stop runs setup with room for the copy", welcome.includes("ensurePrivateClientSetup(user.email)") && welcome.includes("export const maxDuration = 60;"));
check("...then lands them on the dashboard", welcome.includes("redirect(CLIENT_HOME_PATH)"));

check("the membership page lives at /membership", existsSync(join(root, "src/app/(client)/membership/page.tsx")));
check("/portal only redirects to the site", read("src/app/(client)/portal/page.tsx").includes("redirect(CLIENT_HOME_PATH)"));
check("/portal/membership only redirects, keeping ?paid=1", read("src/app/(client)/portal/membership/page.tsx").includes("`${MEMBERSHIP_PATH}?paid=1`"));
for (const gone of ["src/lib/portal.ts", "src/server/data/portal.ts", "src/components/portal/portal-day-nav.tsx"]) check(`portal-only code removed: ${gone}`, !existsSync(join(root, gone)));

const signIn = read("src/app/(auth)/sign-in/page.tsx");
check("both sign-in sides land on the site", signIn.includes(`const callbackUrl = searchParams.get("callbackUrl") || CLIENT_HOME_PATH;`) && !signIn.includes("PORTAL_PATH"));

const payments = read("src/server/data/private-client-payments.ts");
check("crypto checkout returns to /membership", payments.includes("successUrl: `${origin}/membership?paid=1`") && payments.includes("cancelUrl: `${origin}/membership`"));

const subs = read("src/server/data/subscriptions.ts");
check("an active client is Pro in getEntitlementsForUser", /const privateClient = paidTier !== "PRO" && \(await hasActivePrivateClientAccess\(prisma, userId\)\);/.test(subs));
check("...has no pick limit in canTrackPick", subs.includes(`if (await hasActivePrivateClientAccess(prisma, userId)) return { allowed: true, tier: "PRO" };`));
check("...nor in the insert gate (asked only when the count would refuse)", subs.includes("pickCount + rowCount > FREE_PICK_LIMIT && !(await hasActivePrivateClientAccess(tx, userId))"));
check("...the lookup checks status and access end", subs.includes(`where: { userId, status: "ACTIVE", accessUntil: { gt: now } }`));
check("Plans & billing sends a client to their membership", read("src/app/(app)/pricing/page.tsx").includes("if (entitlements.privateClient) redirect(MEMBERSHIP_PATH);"));
check("Settings shows a client their membership, not Stripe billing", read("src/app/(app)/settings/page.tsx").includes("entitlements.privateClient ?"));

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
