// NOWPayments rules (lib/nowpayments.ts) and the shape of the checkout/notification code. Pure, no DB, no network.
//   npx tsx src/lib/nowpayments-acceptance-test.ts
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ipnPaysFor, ipnSignature, parseIpn, paymentStatusLabel, sortKeysDeep, verifyIpnSignature } from "@/lib/nowpayments";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const SECRET = "test-ipn-secret";
const BODY = {
  payment_status: "finished",
  price_currency: "usd",
  price_amount: 50,
  order_id: "pay_1",
  invoice_id: 4522625843,
  payment_id: 5077125051,
  pay_currency: "usdttrc20",
  fee: { depositFee: 0, currency: "usdttrc20", withdrawalFee: 0 },
};

// Signature: HMAC-SHA512 over compact JSON with keys sorted, nested objects too.
expect("keys are sorted at every level", JSON.stringify(sortKeysDeep(BODY.fee)), '{"currency":"usdttrc20","depositFee":0,"withdrawalFee":0}');
const sortedJson =
  '{"fee":{"currency":"usdttrc20","depositFee":0,"withdrawalFee":0},"invoice_id":4522625843,"order_id":"pay_1","pay_currency":"usdttrc20","payment_id":5077125051,"payment_status":"finished","price_amount":50,"price_currency":"usd"}';
const independent = createHmac("sha512", SECRET).update(sortedJson).digest("hex");
expect("signature matches an independent HMAC of the sorted body", ipnSignature(BODY, SECRET), independent);
expect("a correct signature passes", verifyIpnSignature(BODY, independent, SECRET), true);
expect("upper case and spaces around the header still pass", verifyIpnSignature(BODY, `  ${independent.toUpperCase()} `, SECRET), true);
expect("a changed amount fails", verifyIpnSignature({ ...BODY, price_amount: 5000 }, independent, SECRET), false);
expect("the wrong secret fails", verifyIpnSignature(BODY, ipnSignature(BODY, "other"), SECRET), false);
expect("no header fails", verifyIpnSignature(BODY, null, SECRET), false);
expect("no secret fails", verifyIpnSignature(BODY, independent, undefined), false);
expect("a short header fails without throwing", verifyIpnSignature(BODY, "abc", SECRET), false);

// Parsing.
const ipn = parseIpn(BODY)!;
expect("ids come through as strings", [ipn.order_id, ipn.invoice_id, ipn.payment_id], ["pay_1", "4522625843", "5077125051"]);
expect("a numeric-string amount parses", parseIpn({ ...BODY, price_amount: "50.00" })!.price_amount, 50);
expect("a body without a status is rejected", parseIpn({ order_id: "x" }), null);
expect("a non-object body is rejected", parseIpn([1, 2]), null);

// Which notifications add access.
const PAYMENT = { invoiceId: "4522625843", priceUsdCents: 5000 };
expect("finished, USD, full price, same invoice adds access", ipnPaysFor(ipn, PAYMENT), true);
for (const status of ["waiting", "confirming", "confirmed", "sending", "partially_paid", "failed", "refunded", "expired"]) {
  expect(`${status} adds nothing`, ipnPaysFor({ ...ipn, payment_status: status }, PAYMENT), false);
}
expect("a lower price adds nothing", ipnPaysFor({ ...ipn, price_amount: 49.99 }, PAYMENT), false);
expect("another currency adds nothing", ipnPaysFor({ ...ipn, price_currency: "eur" }, PAYMENT), false);
expect("another invoice adds nothing", ipnPaysFor({ ...ipn, invoice_id: "999" }, PAYMENT), false);
expect("a missing amount adds nothing", ipnPaysFor({ ...ipn, price_amount: null }, PAYMENT), false);

expect("labels", [paymentStatusLabel("waiting", false), paymentStatusLabel("finished", true), paymentStatusLabel("partially_paid", false)], [
  "Waiting for payment",
  "Paid, access added",
  "Less than the full amount arrived",
]);

// Source checks.
const root = process.cwd();
const route = readFileSync(join(root, "src/app/api/webhooks/nowpayments/route.ts"), "utf8");
expect("the webhook checks the signature before applying", route.indexOf("verifyIpnSignature(") > 0 && route.indexOf("verifyIpnSignature(") < route.indexOf("applyNowPaymentsIpn("), true);
const data = readFileSync(join(root, "src/server/data/private-client-payments.ts"), "utf8");
expect("access is claimed once, by a conditional update on creditedAt", /updateMany\(\{ where: \{ id: payment\.id, creditedAt: null \}/.test(data), true);
expect("the credit runs in one transaction", data.includes("prisma.$transaction("), true);
expect("no unscoped deleteMany", /deleteMany\(\s*\)/.test(data) || data.includes("deleteMany({})"), false);
const middleware = readFileSync(join(root, "src/middleware.ts"), "utf8");
expect("webhooks stay reachable without a session", middleware.includes("/^\\/api\\/webhooks/"), true);
const action = readFileSync(join(root, "src/server/actions/portal-membership.ts"), "utf8");
expect("production callbacks use the real domain", action.includes('"https://bettingview.app"'), true);
const migration = readFileSync(join(root, "prisma/migrations/20261218150000_add_private_client_payments/migration.sql"), "utf8");
expect("the new table has RLS on", migration.includes('ALTER TABLE "private_client_payments" ENABLE ROW LEVEL SECURITY'), true);

if (failures > 0) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
