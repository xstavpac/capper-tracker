import { NextResponse } from "next/server";
import { parseIpn, verifyIpnSignature } from "@/lib/nowpayments";
import { applyNowPaymentsIpn } from "@/server/data/private-client-payments";

export const dynamic = "force-dynamic";

// NOWPayments' payment notifications (IPN) for private client checkouts. The signature is checked against
// NOWPAYMENTS_IPN_SECRET before anything is read from the body; an unsigned or wrongly signed request changes nothing.
// A "finished" payment for one of our checkouts adds 30 days of access, once (server/data/private-client-payments.ts).
//   - credited / recorded / already credited / unknown order -> 200 (nothing more for NOWPayments to send)
//   - a thrown error -> 500; the transaction rolled back, so NOWPayments' retry applies it cleanly.
export async function POST(request: Request) {
  const secret = process.env.NOWPAYMENTS_IPN_SECRET;
  if (!secret) {
    console.error("[nowpayments-ipn] NOWPAYMENTS_IPN_SECRET is not set");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }

  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return NextResponse.json({ error: "Bad body" }, { status: 400 });
  }
  if (!verifyIpnSignature(body, request.headers.get("x-nowpayments-sig"), secret)) {
    console.error("[nowpayments-ipn] signature check failed");
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const ipn = parseIpn(body);
  if (!ipn) return NextResponse.json({ error: "Bad body" }, { status: 400 });

  try {
    const outcome = await applyNowPaymentsIpn(ipn);
    console.log(JSON.stringify({ tag: "nowpayments-ipn", orderId: ipn.order_id, status: ipn.payment_status, outcome }));
    return NextResponse.json({ received: true, outcome });
  } catch (err) {
    console.error(JSON.stringify({ tag: "nowpayments-ipn-failed", orderId: ipn.order_id, status: ipn.payment_status, message: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ error: "Handler error, nothing recorded" }, { status: 500 });
  }
}
