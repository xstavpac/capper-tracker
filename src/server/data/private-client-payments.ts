import "server-only";
// Private client crypto checkouts: start one (a NOWPayments invoice) and apply NOWPayments' payment notifications.
//
// Egress: tiny. A checkout writes one short row; a notification reads and updates one or two rows by id. The
// membership page reads the client's last 5 checkouts, uncached, only when the client opens that page.
import { prisma } from "@/lib/prisma";
import { extendedAccessUntil, normalizeClientEmail, PRIVATE_CLIENT_PERIOD_DAYS, PRIVATE_CLIENT_PRICE_USD } from "@/lib/private-client";
import { ipnPaysFor, type NowPaymentsIpn } from "@/lib/nowpayments";
import { createNowPaymentsInvoice } from "@/server/payments/nowpayments";
import { bustDirectory, fillGapIfCopyingResumed } from "@/server/data/private-clients";

// A checkout the client started in the last half hour and hasn't paid is reused, so pressing Pay twice doesn't open
// two invoices.
const REUSE_OPEN_CHECKOUT_MS = 30 * 60 * 1000;

export type StartCheckoutResult = { ok: true; invoiceUrl: string } | { ok: false; error: string };

export async function startCryptoCheckout(rawEmail: string, origin: string, now: Date = new Date()): Promise<StartCheckoutResult> {
  const email = normalizeClientEmail(rawEmail);
  const client = await prisma.privateClient.findUnique({ where: { email }, select: { id: true, status: true } });
  if (!client) return { ok: false, error: "We couldn't find your membership." };
  if (client.status === "PAUSED") return { ok: false, error: "Your access is paused. Message the person who invited you." };

  const open = await prisma.privateClientPayment.findFirst({
    where: {
      clientId: client.id,
      creditedAt: null,
      status: { in: ["created", "waiting"] },
      invoiceUrl: { not: null },
      createdAt: { gt: new Date(now.getTime() - REUSE_OPEN_CHECKOUT_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: { invoiceUrl: true },
  });
  if (open?.invoiceUrl) return { ok: true, invoiceUrl: open.invoiceUrl };

  const payment = await prisma.privateClientPayment.create({
    data: { clientId: client.id, email, priceUsdCents: PRIVATE_CLIENT_PRICE_USD * 100, periodDays: PRIVATE_CLIENT_PERIOD_DAYS },
    select: { id: true },
  });
  try {
    const invoice = await createNowPaymentsInvoice({
      orderId: payment.id,
      priceUsd: PRIVATE_CLIENT_PRICE_USD,
      description: `Bettingview private client, ${PRIVATE_CLIENT_PERIOD_DAYS} days`,
      ipnCallbackUrl: `${origin}/api/webhooks/nowpayments`,
      successUrl: `${origin}/portal/membership?paid=1`,
      cancelUrl: `${origin}/portal/membership`,
    });
    await prisma.privateClientPayment.update({
      where: { id: payment.id },
      data: { invoiceId: invoice.invoiceId, invoiceUrl: invoice.invoiceUrl, status: "waiting" },
    });
    return { ok: true, invoiceUrl: invoice.invoiceUrl };
  } catch (err) {
    console.error(JSON.stringify({ tag: "nowpayments-invoice-failed", paymentId: payment.id, message: err instanceof Error ? err.message : String(err) }));
    await prisma.privateClientPayment.update({ where: { id: payment.id }, data: { status: "create_failed" } });
    return { ok: false, error: "The crypto checkout didn't open. Please try again in a minute." };
  }
}

export type IpnOutcome = "credited" | "recorded" | "already_credited" | "unknown_order";

// Applied in one transaction. Access is added at most once per checkout: the row's creditedAt is claimed with a
// conditional update first, so a repeated or concurrent "finished" notification adds nothing.
export async function applyNowPaymentsIpn(ipn: NowPaymentsIpn, now: Date = new Date()): Promise<IpnOutcome> {
  if (!ipn.order_id) return "unknown_order";
  // The client as it was before the credit, for the gap fill below (copying resumes when a lapsed client pays).
  const credit: {
    before?: { status: "ACTIVE" | "PAUSED"; accessUntil: Date; pausedAt: Date | null; setupAt: Date | null; userId: string | null };
    afterUntil?: Date;
  } = {};
  const outcome = await prisma.$transaction(async (tx) => {
    const payment = await tx.privateClientPayment.findUnique({
      where: { id: ipn.order_id! },
      select: { id: true, clientId: true, invoiceId: true, priceUsdCents: true, periodDays: true, creditedAt: true },
    });
    if (!payment) return "unknown_order" as const;
    if (payment.creditedAt) return "already_credited" as const;

    await tx.privateClientPayment.update({
      where: { id: payment.id },
      data: { status: ipn.payment_status, paymentId: ipn.payment_id ?? undefined, payCurrency: ipn.pay_currency ?? undefined },
    });
    if (!payment.clientId || !ipnPaysFor(ipn, payment)) return "recorded" as const;

    const claim = await tx.privateClientPayment.updateMany({ where: { id: payment.id, creditedAt: null }, data: { creditedAt: now } });
    if (claim.count !== 1) return "already_credited" as const;
    const client = await tx.privateClient.findUnique({
      where: { id: payment.clientId },
      select: { status: true, accessUntil: true, pausedAt: true, setupAt: true, userId: true },
    });
    if (!client) return "recorded" as const;
    const afterUntil = extendedAccessUntil(client.accessUntil, now, payment.periodDays);
    credit.before = client;
    credit.afterUntil = afterUntil;
    await tx.privateClient.update({ where: { id: payment.clientId }, data: { accessUntil: afterUntil } });
    return "credited" as const;
  });
  if (outcome === "credited") {
    bustDirectory();
    const b = credit.before;
    const afterUntil = credit.afterUntil;
    if (b && afterUntil) {
      // Best-effort, after the credit committed: a failure here never undoes the payment, and the next extend or the
      // admin's history date can fill it.
      try {
        await fillGapIfCopyingResumed(b, { ...b, accessUntil: afterUntil }, now);
      } catch (err) {
        console.error("[private-client-payments] gap fill failed", err instanceof Error ? err.message : err);
      }
    }
  }
  return outcome;
}

export type ClientPaymentRow = { id: string; createdAtMs: number; status: string; credited: boolean; priceUsdCents: number; payCurrency: string | null };

export async function recentClientPayments(rawEmail: string): Promise<ClientPaymentRow[]> {
  const rows = await prisma.privateClientPayment.findMany({
    where: { email: normalizeClientEmail(rawEmail), status: { not: "create_failed" } },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true, createdAt: true, status: true, creditedAt: true, priceUsdCents: true, payCurrency: true },
  });
  return rows.map((r) => ({ id: r.id, createdAtMs: r.createdAt.getTime(), status: r.status, credited: r.creditedAt !== null, priceUsdCents: r.priceUsdCents, payCurrency: r.payCurrency }));
}
