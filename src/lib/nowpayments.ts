// NOWPayments rules that don't touch the network or the database: the IPN signature check and which notifications
// add access. The API calls are in server/payments/nowpayments.ts; the database side in
// server/data/private-client-payments.ts.
import { createHmac, timingSafeEqual } from "node:crypto";

export const NOWPAYMENTS_API_BASE = "https://api.nowpayments.io/v1";

// NOWPayments signs each notification (header x-nowpayments-sig) with HMAC-SHA512 over the body's JSON, re-serialized
// with every object's keys sorted alphabetically (nested objects too) and no spaces, keyed by the IPN secret.
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, sortKeysDeep(obj[k])]));
  }
  return value;
}

export function ipnSignature(body: unknown, secret: string): string {
  return createHmac("sha512", secret).update(JSON.stringify(sortKeysDeep(body))).digest("hex");
}

export function verifyIpnSignature(body: unknown, header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!header || !secret) return false;
  const expected = Buffer.from(ipnSignature(body, secret), "utf8");
  const got = Buffer.from(header.trim().toLowerCase(), "utf8");
  return expected.length === got.length && timingSafeEqual(expected, got);
}

// The fields of a notification this app reads. Everything else NOWPayments sends is ignored.
export type NowPaymentsIpn = {
  order_id: string | null;
  payment_id: string | null;
  invoice_id: string | null;
  payment_status: string;
  price_amount: number | null;
  price_currency: string | null;
  pay_currency: string | null;
};

function str(v: unknown): string | null {
  if (typeof v === "string" && v.length > 0) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export function parseIpn(body: unknown): NowPaymentsIpn | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const status = str(b.payment_status);
  if (!status) return null;
  return {
    order_id: str(b.order_id),
    payment_id: str(b.payment_id),
    invoice_id: str(b.invoice_id),
    payment_status: status.toLowerCase(),
    price_amount: num(b.price_amount),
    price_currency: str(b.price_currency)?.toLowerCase() ?? null,
    pay_currency: str(b.pay_currency)?.toLowerCase() ?? null,
  };
}

// Only "finished" means the full amount arrived and NOWPayments settled it. "confirmed" and "sending" are still on
// the way; "partially_paid" means the client sent less than the invoice. None of those add access.
export const NOWPAYMENTS_PAID_STATUS = "finished";

// A notification adds access only when it is "finished", for the invoice this checkout made, priced in USD at no less
// than what the checkout asked.
export function ipnPaysFor(ipn: NowPaymentsIpn, payment: { invoiceId: string | null; priceUsdCents: number }): boolean {
  if (ipn.payment_status !== NOWPAYMENTS_PAID_STATUS) return false;
  if (ipn.price_currency !== "usd" || ipn.price_amount === null) return false;
  if (Math.round(ipn.price_amount * 100) < payment.priceUsdCents) return false;
  if (payment.invoiceId && ipn.invoice_id && ipn.invoice_id !== payment.invoiceId) return false;
  return true;
}

// Plain words for a checkout's state on the client's membership page.
export function paymentStatusLabel(status: string, credited: boolean): string {
  if (credited) return "Paid, access added";
  switch (status) {
    case "created":
    case "waiting":
      return "Waiting for payment";
    case "confirming":
    case "confirmed":
    case "sending":
      return "Payment received, confirming";
    case "partially_paid":
      return "Less than the full amount arrived";
    case "finished":
      return "Paid";
    case "expired":
      return "Expired, nothing was paid";
    case "failed":
      return "Failed";
    case "refunded":
      return "Refunded";
    default:
      return status;
  }
}
