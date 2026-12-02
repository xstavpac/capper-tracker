"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-client-error";

// Mounted once in the root layout: uncaught errors and unhandled promise rejections anywhere on the page are
// reported to /api/client-error (lib/client-error.ts). Errors React catches in a render go through the error
// boundaries instead ((app)/error.tsx, app/global-error.tsx), which report them themselves. Renders nothing.
export function ClientErrorListener() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => reportClientError(e.error ?? e.message, "error");
    const onRejection = (e: PromiseRejectionEvent) => reportClientError(e.reason, "unhandledrejection");
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
