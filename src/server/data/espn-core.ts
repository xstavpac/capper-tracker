// ESPN's core API (sports.core.api.espn.com/v2) - the source for the teams table and, later, team lines and
// profiles. Every response is a JSON object whose linked resources are { $ref } URLs; this module only fetches
// and throttles. Never called at request time: only the team-data cron and the admin trigger reach it.

export const ESPN_CORE_BASE = "https://sports.core.api.espn.com/v2/sports/";
export const ESPN_CORE_TIMEOUT_MS = 10_000;

export class EspnCoreError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
  }
}

// One GET, JSON body. A 404 (ESPN's answer for "no such resource", e.g. odds on a game that never had a line)
// returns null; any other non-OK status, a timeout or a non-JSON body throws. One retry, after a short pause,
// for a 429/5xx or a network failure - the core API sheds load that way now and then.
export async function espnCoreJson<T = unknown>(url: string): Promise<T | null> {
  const full = url.startsWith("http") ? url.replace(/^http:/, "https:") : ESPN_CORE_BASE + url;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(full, { cache: "no-store", signal: AbortSignal.timeout(ESPN_CORE_TIMEOUT_MS) });
    } catch (err) {
      if (attempt === 0) {
        await pause(400);
        continue;
      }
      throw new EspnCoreError(`ESPN core fetch failed: ${err instanceof Error ? err.message : String(err)} (${full})`, null);
    }
    if (res.status === 404) return null;
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      await pause(800);
      continue;
    }
    if (!res.ok) throw new EspnCoreError(`ESPN core ${res.status} (${full})`, res.status);
    return (await res.json()) as T;
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// Runs fn over items with at most `limit` in flight, results in input order. A rejection rejects the whole
// call (callers that want per-item failure tolerance catch inside fn).
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// The id at the end of a { $ref } URL's path segment: refId(".../teams/7?lang=en", "teams") === "7".
export function refId(ref: unknown, segment: string): string | null {
  const url = typeof ref === "string" ? ref : ref && typeof ref === "object" ? (ref as { $ref?: unknown }).$ref : null;
  if (typeof url !== "string") return null;
  const m = new RegExp(`/${segment}/(\\d+)`).exec(url);
  return m ? m[1] : null;
}
