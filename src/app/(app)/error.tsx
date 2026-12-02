"use client";

import { ErrorCard } from "@/components/error-card";

// Any exception in an (app) page (a render, or an effect such as a score tick) shows this card inside the app's
// shell (header and nav stay) instead of Next's blank "Application error" page, and is reported to the logs.
export default function AppError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorCard error={error} />;
}
