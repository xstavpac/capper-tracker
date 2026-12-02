// The browser half of client error reporting (lib/client-error.ts): one best-effort POST per report, at most 5 a
// minute from a page and the same message once a minute. Never throws: reporting an error must not cause one.
import { buildClientErrorReport, CLIENT_ERROR_ENDPOINT, ClientErrorLimiter, type ClientErrorSource } from "@/lib/client-error";

const limiter = new ClientErrorLimiter(5, 60_000, 50);

export function reportClientError(error: unknown, source: ClientErrorSource): void {
  try {
    if (typeof window === "undefined") return;
    const openMs = typeof performance !== "undefined" && Number.isFinite(performance.timeOrigin) ? Date.now() - performance.timeOrigin : null;
    const report = buildClientErrorReport({
      error,
      source,
      path: window.location.pathname,
      ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
      openMs,
    });
    if (!limiter.allow("page", report.message, Date.now())) return;
    // keepalive: a report sent just before the user hits Reload still arrives.
    void fetch(CLIENT_ERROR_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Best effort only.
  }
}
