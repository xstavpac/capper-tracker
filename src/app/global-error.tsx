"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";

// The last resort: an exception in the root layout itself (or one (app)/error.tsx can't catch, such as in the
// (app) layout). It replaces the root layout, so it brings its own <html> / <body> and inline styles (the site's
// stylesheet may not be loaded here). Never a blank page: a card with Reload and a link to the Dashboard.
export default function GlobalError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, "global-boundary");
  }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f5f7fb", fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", color: "#0f172a" }}>
        <div role="alert" style={{ maxWidth: 440, margin: 16, padding: 40, textAlign: "center", background: "#ffffff", borderRadius: 16, boxShadow: "0 1px 2px rgba(15,23,42,.06), 0 8px 24px rgba(15,23,42,.08)" }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Something went wrong</h1>
          <p style={{ margin: "6px 0 0", fontSize: 14, color: "#64748b" }}>This page hit an error. Reloading usually fixes it.</p>
          <div style={{ marginTop: 20, display: "flex", gap: 12, justifyContent: "center" }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ border: 0, cursor: "pointer", borderRadius: 999, background: "#2563eb", color: "#ffffff", padding: "8px 20px", fontSize: 14, fontWeight: 500 }}
            >
              Reload
            </button>
            <a href="/dashboard" style={{ borderRadius: 999, border: "1px solid #e2e8f0", color: "#0f172a", padding: "8px 20px", fontSize: 14, fontWeight: 500, textDecoration: "none" }}>
              Back to Dashboard
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
