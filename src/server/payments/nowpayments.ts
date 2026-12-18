import "server-only";
import { NOWPAYMENTS_API_BASE } from "@/lib/nowpayments";

// The one NOWPayments API call this app makes: create a hosted invoice. The key comes from NOWPAYMENTS_API_KEY
// (Vercel env) and never leaves the server.
export type CreatedInvoice = { invoiceId: string; invoiceUrl: string };

// The client is sent to this address, so it must be NOWPayments' own https page.
function isNowPaymentsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (u.hostname === "nowpayments.io" || u.hostname.endsWith(".nowpayments.io"));
  } catch {
    return false;
  }
}

export function nowPaymentsConfigured(): boolean {
  return Boolean(process.env.NOWPAYMENTS_API_KEY && process.env.NOWPAYMENTS_IPN_SECRET);
}

export async function createNowPaymentsInvoice(input: {
  orderId: string;
  priceUsd: number;
  description: string;
  ipnCallbackUrl: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<CreatedInvoice> {
  const apiKey = process.env.NOWPAYMENTS_API_KEY;
  if (!apiKey) throw new Error("NOWPAYMENTS_API_KEY is not set");
  const res = await fetch(`${NOWPAYMENTS_API_BASE}/invoice`, {
    method: "POST",
    headers: { "x-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      price_amount: input.priceUsd,
      price_currency: "usd",
      order_id: input.orderId,
      order_description: input.description,
      ipn_callback_url: input.ipnCallbackUrl,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { id?: unknown; invoice_url?: unknown } | null;
  const invoiceId = data?.id != null ? String(data.id) : "";
  const invoiceUrl = typeof data?.invoice_url === "string" ? data.invoice_url : "";
  if (!res.ok || !invoiceId || !isNowPaymentsUrl(invoiceUrl)) {
    throw new Error(`NOWPayments invoice failed: HTTP ${res.status}`);
  }
  return { invoiceId, invoiceUrl };
}
