import { BODY_MAX, clientErrorLogLine, ClientErrorLimiter, sanitizeClientErrorReport } from "@/lib/client-error";

export const dynamic = "force-dynamic";

// POST /api/client-error: a browser's report of a client-side exception (lib/client-error.ts). It only writes one
// compact JSON line to the function log, "[client-error] {...}" - no database read or write, no session needed
// (public in middleware.ts, so a signed-out page's crash is reported too). At most 5 a minute per client IP and the
// same message once a minute (per server instance), on top of the browser's own limit.
const limiter = new ClientErrorLimiter(5, 60_000, 2_000);

export async function POST(request: Request): Promise<Response> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (text.length > BODY_MAX) return new Response(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const report = sanitizeClientErrorReport(body);
  if (!report) return new Response(null, { status: 400 });
  const client = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!limiter.allow(client, report.message, Date.now())) return new Response(null, { status: 429 });
  console.error(clientErrorLogLine(report));
  return new Response(null, { status: 204 });
}
