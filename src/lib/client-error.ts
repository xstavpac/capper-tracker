// Client-side exceptions, reported to the server's logs. The page's error boundaries ((app)/error.tsx,
// app/global-error.tsx) and the window error / unhandledrejection listener (components/client-error-listener.tsx)
// send one compact report each to POST /api/client-error, which only console.errors a single JSON line starting
// with CLIENT_ERROR_LOG_PREFIX (search the Vercel logs for it). No database reads or writes anywhere.
//
// Pure and client-safe: the payload builder, the server's validation, and the rate limiter both sides use.

export const CLIENT_ERROR_ENDPOINT = "/api/client-error";
export const CLIENT_ERROR_LOG_PREFIX = "[client-error]";
export const MESSAGE_MAX = 500;
export const STACK_MAX = 2048;
const PATH_MAX = 300;
const UA_MAX = 300;
const DIGEST_MAX = 64;
// Same as HYDRATION_MAX in lib/hydration-watch.ts (kept here so this file imports nothing).
const HYDRATION_MAX = 600;
// The request body the route reads at most (bytes).
export const BODY_MAX = 8 * 1024;

export type ClientErrorSource = "boundary" | "global-boundary" | "error" | "unhandledrejection";
const SOURCES: ClientErrorSource[] = ["boundary", "global-boundary", "error", "unhandledrejection"];

export type ClientErrorReport = {
  source: ClientErrorSource;
  message: string;
  stack: string | null;
  // React's error number when the message is a minified React error ("Minified React error #185"), else null.
  reactError: number | null;
  // Next's digest for a server-side error rendered by a boundary, else null.
  digest: string | null;
  path: string;
  ua: string;
  // How long the page had been open (since its document loaded), in minutes, one decimal.
  openMin: number | null;
  // For a React hydration error only: where the server's and the client's text first differed
  // (lib/hydration-watch.ts), at most HYDRATION_MAX characters. Else null.
  hydration: string | null;
};

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

export function reactErrorNumber(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /Minified React error #(\d+)/.exec(text) ?? /react\.dev\/errors\/(\d+)/.exec(text) ?? /[?&]invariant=(\d+)/.exec(text);
  return m ? Number(m[1]) : null;
}

// What a thrown value says about itself (anything can be thrown or rejected).
export function describeThrown(value: unknown): { message: string; stack: string | null; digest: string | null } {
  if (value instanceof Error) {
    const digest = (value as Error & { digest?: unknown }).digest;
    return { message: (value.name && value.name !== "Error" ? value.name + ": " : "") + value.message, stack: value.stack ?? null, digest: typeof digest === "string" ? digest : null };
  }
  if (value && typeof value === "object") {
    const o = value as { message?: unknown; stack?: unknown };
    if (typeof o.message === "string") return { message: o.message, stack: typeof o.stack === "string" ? o.stack : null, digest: null };
    try {
      return { message: JSON.stringify(value), stack: null, digest: null };
    } catch {
      return { message: String(value), stack: null, digest: null };
    }
  }
  return { message: String(value), stack: null, digest: null };
}

export function buildClientErrorReport(input: { error: unknown; source: ClientErrorSource; path: string; ua: string; openMs: number | null; hydration?: string | null }): ClientErrorReport {
  const d = describeThrown(input.error);
  const message = clip(d.message || "(no message)", MESSAGE_MAX);
  const stack = d.stack ? clip(d.stack, STACK_MAX) : null;
  return {
    source: input.source,
    message,
    stack,
    reactError: reactErrorNumber(d.message) ?? reactErrorNumber(d.stack),
    digest: d.digest ? clip(d.digest, DIGEST_MAX) : null,
    path: clip(input.path, PATH_MAX),
    ua: clip(input.ua, UA_MAX),
    openMin: input.openMs !== null && Number.isFinite(input.openMs) && input.openMs >= 0 ? Math.round(input.openMs / 6000) / 10 : null,
    hydration: input.hydration ? clip(input.hydration, HYDRATION_MAX) : null,
  };
}

// The route's validation: a report the client could have built, clipped again (never trust the client's sizes).
export function sanitizeClientErrorReport(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.message !== "string" || b.message.length === 0) return null;
  if (!SOURCES.includes(b.source as ClientErrorSource)) return null;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 ? clip(v, max) : null);
  const message = clip(b.message, MESSAGE_MAX);
  const stack = str(b.stack, STACK_MAX);
  const openMin = typeof b.openMin === "number" && Number.isFinite(b.openMin) && b.openMin >= 0 && b.openMin < 1e7 ? Math.round(b.openMin * 10) / 10 : null;
  return {
    source: b.source as ClientErrorSource,
    message,
    stack,
    reactError: typeof b.reactError === "number" && Number.isInteger(b.reactError) && b.reactError > 0 && b.reactError < 100000 ? b.reactError : reactErrorNumber(message),
    digest: str(b.digest, DIGEST_MAX),
    path: str(b.path, PATH_MAX) ?? "",
    ua: str(b.ua, UA_MAX) ?? "",
    openMin,
    hydration: str(b.hydration, HYDRATION_MAX),
  };
}

// The one log line per report: the prefix, then compact JSON.
// The stack goes last: Vercel's log view cuts a long line, and the stack is the least useful part to lose (a cut
// line used to hide the hydration summary behind 2 KB of stack).
export function clientErrorLogLine(r: ClientErrorReport): string {
  const { stack, ...rest } = r;
  return CLIENT_ERROR_LOG_PREFIX + " " + JSON.stringify({ ...rest, stack });
}

// At most `max` reports per client per window, and the same message from one client at most once per window.
// Used by the browser (per page) and by the route (per client IP, per server instance). Bounded memory.
export class ClientErrorLimiter {
  private hits = new Map<string, number[]>();
  private seen = new Map<string, number>();

  constructor(
    private readonly max = 5,
    private readonly windowMs = 60_000,
    private readonly maxKeys = 2_000
  ) {}

  allow(client: string, message: string, now: number): boolean {
    const dedupeKey = client + "\u0000" + message;
    const last = this.seen.get(dedupeKey);
    if (last !== undefined && now - last < this.windowMs) return false;
    const recent = (this.hits.get(client) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(client, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(client, recent);
    this.seen.set(dedupeKey, now);
    this.prune(now);
    return true;
  }

  private prune(now: number) {
    if (this.hits.size <= this.maxKeys && this.seen.size <= this.maxKeys) return;
    for (const [k, ts] of Array.from(this.hits.entries())) if (ts.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    for (const [k, t] of Array.from(this.seen.entries())) if (now - t >= this.windowMs) this.seen.delete(k);
    // Still too many live clients: drop the oldest entries (Map keeps insertion order).
    while (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value as string);
    while (this.seen.size > this.maxKeys) this.seen.delete(this.seen.keys().next().value as string);
  }
}
