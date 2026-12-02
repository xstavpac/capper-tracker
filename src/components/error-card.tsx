"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";
import type { ClientErrorSource } from "@/lib/client-error";

// What an error boundary shows instead of a blank "Application error" page ((app)/error.tsx): a card in the
// site's style with a hard Reload and a way back to the Dashboard. The error is reported once
// (lib/report-client-error.ts) so it lands in the server logs.
export function ErrorCard({ error, source = "boundary" }: { error: Error & { digest?: string }; source?: ClientErrorSource }) {
  useEffect(() => {
    reportClientError(error, source);
  }, [error, source]);

  return (
    <div className="mx-auto my-10 max-w-lg rounded-card bg-card p-10 text-center shadow-soft" role="alert">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted">
        <svg viewBox="0 0 24 24" className="h-5 w-5 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        </svg>
      </div>
      <h1 className="text-lg font-semibold text-foreground">Something went wrong</h1>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">This page hit an error. Reloading usually fixes it.</p>
      <div className="mt-5 flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-full bg-brand-600 px-5 py-2 text-sm font-medium text-white shadow-soft transition hover:bg-brand-700"
        >
          Reload
        </button>
        {/* A plain link (full navigation): the client router may be what broke. */}
        <a href="/dashboard" className="rounded-full border border-border px-5 py-2 text-sm font-medium text-foreground transition hover:bg-muted">
          Back to Dashboard
        </a>
      </div>
    </div>
  );
}
