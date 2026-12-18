"use client";

import { useState, useTransition } from "react";
import { startCryptoCheckoutAction } from "@/server/actions/portal-membership";

// Opens a NOWPayments checkout for $50 / 30 days and sends the client to it. The amount and the client are set on the
// server; this button only asks for a checkout.
export function CryptoPayButton({ label }: { label: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const res = await startCryptoCheckoutAction();
            if (res.ok) window.location.assign(res.invoiceUrl);
            else setError(res.error);
          })
        }
        className="inline-flex h-11 w-full items-center justify-center rounded-full bg-brand-600 px-6 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
      >
        {pending ? "Opening checkout…" : label}
      </button>
      {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
    </div>
  );
}
