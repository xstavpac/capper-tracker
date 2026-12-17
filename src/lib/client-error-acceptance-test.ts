// Client error reporting (lib/client-error.ts, app/api/client-error/route.ts, the error boundaries): the report a
// browser builds, the route's validation and rate limit, the single "[client-error]" log line it writes (and
// nothing else: no database), the (app) error card (Reload + Back to Dashboard, one report), the global error page,
// and the route being public in the middleware.
// Run: npx tsx src/lib/client-error-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import {
  buildClientErrorReport,
  ClientErrorLimiter,
  clientErrorLogLine,
  MESSAGE_MAX,
  reactErrorNumber,
  sanitizeClientErrorReport,
  STACK_MAX,
} from "@/lib/client-error";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const pass = a === e;
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  got ${a}, expected ${e}`}`);
  if (!pass) failures++;
}

async function main() {
  // ---- the report ----
  check("React error number from a minified message", reactErrorNumber("Minified React error #185; visit https://react.dev/errors/185 for"), 185);
  check("...from a decoder URL", reactErrorNumber("see https://reactjs.org/docs/error-decoder.html?invariant=418"), 418);
  check("...none for an ordinary error", reactErrorNumber("TypeError: Illegal invocation"), null);

  const big = new TypeError("Illegal invocation");
  big.stack = "TypeError: Illegal invocation\n" + "    at M.observe (1750.js:1:3113)\n".repeat(200);
  const r = buildClientErrorReport({ error: big, source: "boundary", path: "/live", ua: "Mozilla/5.0 test", openMs: 7 * 3600_000 + 30 * 60_000 });
  check("message keeps the error's name", r.message, "TypeError: Illegal invocation");
  check("stack trimmed to 2 KB", r.stack?.length, STACK_MAX);
  check("open time in minutes", r.openMin, 450);
  check("path and user agent", [r.path, r.ua], ["/live", "Mozilla/5.0 test"]);
  check("no React number, no digest", [r.reactError, r.digest], [null, null]);
  const withDigest = Object.assign(new Error("Minified React error #185; visit https://react.dev/errors/185"), { digest: "123456" });
  const r2 = buildClientErrorReport({ error: withDigest, source: "global-boundary", path: "/picks", ua: "", openMs: null });
  check("React number and digest carried", [r2.reactError, r2.digest, r2.openMin], [185, "123456", null]);
  check("a thrown non-Error (rejection reason) still reports", buildClientErrorReport({ error: { code: 5 }, source: "unhandledrejection", path: "/", ua: "", openMs: 0 }).message, '{"code":5}');
  check("a long message is clipped", buildClientErrorReport({ error: new Error("x".repeat(5000)), source: "error", path: "/", ua: "", openMs: 0 }).message.length, MESSAGE_MAX);

  // ---- server validation ----
  check("valid report passes", sanitizeClientErrorReport(r)?.message, "TypeError: Illegal invocation");
  check("rejects no message", sanitizeClientErrorReport({ ...r, message: "" }), null);
  check("rejects an unknown source", sanitizeClientErrorReport({ ...r, source: "server" }), null);
  check("rejects a non-object", [sanitizeClientErrorReport("x"), sanitizeClientErrorReport([r]), sanitizeClientErrorReport(null)], [null, null, null]);
  const huge = sanitizeClientErrorReport({ ...r, stack: "s".repeat(50_000), message: "m".repeat(9_000), path: "/p".repeat(1000), openMin: -3 });
  check("clips client-sent sizes again", [huge?.stack?.length, huge?.message.length, (huge?.path.length ?? 0) <= 300, huge?.openMin], [STACK_MAX, MESSAGE_MAX, true, null]);
  check("log line: prefix + compact JSON", clientErrorLogLine(r).startsWith('[client-error] {"source":"boundary","message":"TypeError: Illegal invocation"'), true);
  check("log line: the stack comes last", Object.keys(JSON.parse(clientErrorLogLine(r).slice("[client-error] ".length))).pop(), "stack");

  // ---- limiter ----
  {
    const l = new ClientErrorLimiter(5, 60_000, 10);
    const t0 = 1_000_000;
    check("same message twice in a minute: once", [l.allow("a", "m", t0), l.allow("a", "m", t0 + 1000)], [true, false]);
    const five = [1, 2, 3, 4, 5].map((i) => l.allow("b", "m" + i, t0 + i));
    check("five different messages pass, the sixth is limited", [...five, l.allow("b", "m6", t0 + 6)], [true, true, true, true, true, false]);
    check("another client is not limited by the first", l.allow("c", "m", t0 + 7), true);
    check("after the window: allowed again (incl. the same message)", [l.allow("b", "m7", t0 + 61_000), l.allow("a", "m", t0 + 61_000)], [true, true]);
    for (let i = 0; i < 100; i++) l.allow("client" + i, "x", t0 + 200_000 + i);
    const size = (l as unknown as { hits: Map<string, unknown> }).hits.size;
    check("memory stays bounded", size <= 10, true);
  }

  // ---- the route ----
  {
    const src = readFileSync(join(__dirname, "..", "app", "api", "client-error", "route.ts"), "utf8");
    check("route imports no database code", /prisma|@\/server\//.test(src), false);
    const logged: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    const { POST } = await import("@/app/api/client-error/route");
    const post = (body: string, ip = "1.2.3.4") => POST(new Request("http://x/api/client-error", { method: "POST", body, headers: { "x-forwarded-for": ip + ", 10.0.0.1" } }));
    const ok = await post(JSON.stringify(r));
    const dup = await post(JSON.stringify(r));
    const bad = await post("{not json");
    const invalid = await post(JSON.stringify({ message: "" , source: "boundary" }));
    const tooBig = await post(JSON.stringify({ ...r, stack: "s".repeat(20_000) }));
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await post(JSON.stringify({ ...r, message: "other " + i }), "5.6.7.8")).status);
    console.error = orig;
    check("valid report: 204", ok.status, 204);
    check("same message again from that client: 429 (deduped)", dup.status, 429);
    check("malformed JSON: 400; invalid report: 400; over 8 KB: 413", [bad.status, invalid.status, tooBig.status], [400, 400, 413]);
    check("per client: 5 a minute, then 429", statuses, [204, 204, 204, 204, 204, 429]);
    check("one log line per accepted report, each starting [client-error]", [logged.length, logged.every((l) => l.startsWith("[client-error] {"))], [6, true]);
    check("the line carries the trimmed stack, path and open minutes", JSON.parse(logged[0].slice("[client-error] ".length)).path === "/live" && JSON.parse(logged[0].slice(15)).openMin === 450, true);
  }

  // ---- middleware: public ----
  {
    const mw = readFileSync(join(__dirname, "..", "middleware.ts"), "utf8");
    check("middleware lists /api/client-error as public", mw.includes("/^\\/api\\/client-error$/,"), true);
  }

  // ---- the boundaries ----
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/live", pretendToBeVisual: true });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const posts: { url: string; body: string }[] = [];
  g.fetch = (url: string, init?: { body?: string }) => {
    posts.push({ url: String(url), body: init?.body ?? "" });
    return Promise.resolve({ ok: true, status: 204 });
  };
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { default: AppError } = await import("@/app/(app)/error");
  const { default: GlobalError } = await import("@/app/global-error");
  {
    const c = win.document.createElement("div");
    win.document.body.appendChild(c);
    const root = createRoot(c);
    const err = new TypeError("Illegal invocation");
    await React.act(async () => {
      root.render(React.createElement(AppError, { error: err, reset: () => {} }));
    });
    check("(app) error card: title", c.querySelector("h1")?.textContent, "Something went wrong");
    check("...a Reload button", Array.from(c.querySelectorAll("button")).map((b) => b.textContent), ["Reload"]);
    check("...a full-navigation link to the Dashboard", [c.querySelector("a")?.getAttribute("href"), c.querySelector("a")?.textContent], ["/dashboard", "Back to Dashboard"]);
    check("...one report posted to /api/client-error", posts.map((p) => [p.url, JSON.parse(p.body).source, JSON.parse(p.body).message]), [["/api/client-error", "boundary", "TypeError: Illegal invocation"]]);
    await React.act(async () => {
      root.render(React.createElement(AppError, { error: err, reset: () => {} }));
    });
    check("...re-rendering with the same error does not report again", posts.length, 1);
    await React.act(async () => root.unmount());
  }
  {
    const html = renderToStaticMarkup(React.createElement(GlobalError, { error: new Error("boom"), reset: () => {} }));
    check("global error: its own <html>/<body>, the card, Reload and the Dashboard link", [html.startsWith("<html"), html.includes("<body"), html.includes("Something went wrong"), html.includes(">Reload</button>"), html.includes('href="/dashboard"')], [true, true, true, true, true]);
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => {
  console.log("FAIL: harness error", e);
  process.exit(1);
});
