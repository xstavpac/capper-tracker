// The hydration-mismatch aid (lib/hydration-watch.ts): the <head> script's record of what React replaced, the
// one-line summary that goes into a hydration error's client error report, and that other errors get none.
// Run: npx tsx src/lib/hydration-watch-acceptance-test.ts
import { JSDOM } from "jsdom";
import { buildClientErrorReport, sanitizeClientErrorReport } from "@/lib/client-error";
import { firstDifference, HYDRATION_MAX, HYDRATION_WATCH_SCRIPT, summarizeHydration, type HydrationSnapshot } from "@/lib/hydration-watch";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const pass = a === e;
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  got ${a}, expected ${e}`}`);
  if (!pass) failures++;
}

async function main() {
  // ---- the diff ----
  check("first difference, with context", firstDifference("Record 102-87-3 today", "Record 102-88-3 today"), { server: "Record 102-8[7-3 today]", client: "Record 102-8[8-3 today]" });
  check("identical texts: none", firstDifference("a  b", "a b"), null);
  const long = "x".repeat(100);
  check("long common start is cut to 40 characters", firstDifference(long + "AM", long + "PM")?.server, "…" + "x".repeat(40) + "[AM]");

  // ---- the summary ----
  const empty: HydrationSnapshot = { early: [], removed: "", added: "", changed: [] };
  check("nothing recorded: no summary", summarizeHydration(empty), null);
  check("no watch: no summary", summarizeHydration(null), null);
  check(
    "server vs client text",
    summarizeHydration({ ...empty, removed: "Starts 7:05 PM CST", added: "Starts 6:05 PM CST" }),
    'server "Starts [7:05 PM CST]" client "Starts [6:05 PM CST]"'
  );
  check(
    "an edit before hydration is named",
    summarizeHydration({ ...empty, early: [{ ms: 812.4, removed: "", added: "(555) 010-2030", changed: [] }] }),
    'before hydration (1 batch, first at 812ms): added "(555) 010-2030"'
  );
  const huge = summarizeHydration({ ...empty, removed: "a".repeat(5000) + "b", added: "a".repeat(5000) + "c", changed: ["z".repeat(300), "y".repeat(300)] });
  check("summary capped", (huge ?? "").length, HYDRATION_MAX);

  // ---- the report field ----
  const r = buildClientErrorReport({ error: new Error("Minified React error #425"), source: "error", path: "/live", ua: "x", openMs: 1000, hydration: "server \"a\" client \"b\"" });
  check("report carries the summary", r.hydration, 'server "a" client "b"');
  check("report without one: null", buildClientErrorReport({ error: new Error("boom"), source: "error", path: "/", ua: "x", openMs: null }).hydration, null);
  check("route keeps it, clipped", sanitizeClientErrorReport({ ...r, hydration: "h".repeat(2000) })?.hydration?.length, HYDRATION_MAX);
  check("route drops a non-string", sanitizeClientErrorReport({ ...r, hydration: 5 })?.hydration, null);

  // ---- the <head> script in a page ----
  const dom = new JSDOM(`<!doctype html><html><head></head><body><main><div id="b"><p>Starts 7:05 PM</p></div></main></body></html>`, { runScripts: "outside-only" });
  const w = dom.window;
  // Parsing done (the script ignores the parser's own inserts while the document is loading).
  if (w.document.readyState === "loading") await new Promise((res) => w.document.addEventListener("DOMContentLoaded", res));
  w.eval(HYDRATION_WATCH_SCRIPT);
  const watch = (w as unknown as { __bvHydration: { take: () => HydrationSnapshot; early: unknown[] } }).__bvHydration;
  check("script installs the watch", typeof watch?.take, "function");
  // A browser rewrite after parsing, before React: delivered to the observer as its own batch.
  const p = w.document.querySelector("p")!;
  p.firstChild!.nodeValue = "Starts 7:05 PM!";
  await new Promise((res) => setTimeout(res, 0));
  check("an early edit is kept", (watch.early[0] as { changed: string[] })?.changed, ["Starts 7:05 PM -> Starts 7:05 PM!"]);
  // React throwing away the server's boundary and rendering its own, then reporting the error in the same task.
  const b = w.document.getElementById("b")!;
  b.innerHTML = "<p>Starts 6:05 PM</p>";
  const snap = watch.take();
  check("takeRecords sees the replacement", [snap.removed, snap.added], ["Starts 7:05 PM!", "Starts 6:05 PM"]);
  check("a second error in the same commit gets the same text", watch.take().added, "Starts 6:05 PM");
  check("summary of the page", summarizeHydration(snap)?.startsWith('server "Starts [7:05 PM!]" client "Starts [6:05 PM]"'), true);

  // React's Suspense markers are comments ("$"); they must not count as text, or every diff starts at character 0.
  const dom2 = new JSDOM(`<!doctype html><html><head></head><body><main id="m"><!--$--><h1>Picks</h1><p>92-133-3</p><!--/$--></main></body></html>`, { runScripts: "outside-only" });
  const w2 = dom2.window;
  if (w2.document.readyState === "loading") await new Promise((res) => w2.document.addEventListener("DOMContentLoaded", res));
  w2.eval(HYDRATION_WATCH_SCRIPT);
  const watch2 = (w2 as unknown as { __bvHydration: { take: () => HydrationSnapshot } }).__bvHydration;
  w2.document.getElementById("m")!.innerHTML = "<h1>Picks</h1><p>92-134-3</p>";
  const snap2 = watch2.take();
  check("Suspense comment markers are not counted", [snap2.removed, snap2.added], ["Picks92-133-3", "Picks92-134-3"]);
  check("diff points at the real difference", firstDifference(snap2.removed, snap2.added)?.server, "Picks92-13[3-3]");

  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed.");
}

main();
