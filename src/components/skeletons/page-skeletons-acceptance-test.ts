// The four main tabs' loading.tsx skeletons, and the two navigation rules that go with them.
// Pure: renders the skeletons to static markup and reads source files. No database, no network.
//
// Run: npx tsx src/components/skeletons/page-skeletons-acceptance-test.ts
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

let failures = 0;
function check(label: string, ok: boolean) {
  console.log((ok ? "PASS: " : "FAIL: ") + label);
  if (!ok) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const APP = "src/app/(app)/";

// Each skeleton sits beside its page, and only there: /live, /picks and /cappers have routes under
// them, which a loading.tsx one level up would cover with the wrong page's frame.
for (const dir of ["live/(board)", "picks/(ledger)", "cappers/(list)", "dashboard"]) {
  check(dir + " has page.tsx and loading.tsx together", existsSync(APP + dir + "/page.tsx") && existsSync(APP + dir + "/loading.tsx"));
}
for (const seg of ["live", "picks", "cappers"]) {
  check(seg + " has no loading.tsx over its child routes", !existsSync(APP + seg + "/loading.tsx"));
}
check("the (app) group has no catch-all loading.tsx", !existsSync(APP + "loading.tsx"));

const source = read("src/components/skeletons/page-skeletons.tsx");
check("the skeletons read no data", !/@\/server\/|@\/lib\/prisma|\bfetch\(|\bawait\b|"use client"/.test(source));

async function main() {
  // tsx compiles .tsx with the classic runtime here, and next/font needs Next's compiler.
  (globalThis as unknown as { React: typeof React }).React = React;
  const Module = require("node:module");
  const load = Module._load;
  Module._load = function (request: string, ...rest: unknown[]) {
    if (request === "next/font/local") return { __esModule: true, default: () => ({ className: "font" }) };
    return load.call(this, request, ...rest);
  };
  const skeletons = await import("@/components/skeletons/page-skeletons");

  const cases = [
    { name: "Live", Component: skeletons.LiveSkeleton, page: APP + "live/(board)/page.tsx", banner: "src/components/live/live-banner.tsx" },
    { name: "Picks", Component: skeletons.PicksSkeleton, page: APP + "picks/(ledger)/page.tsx", banner: APP + "picks/(ledger)/page.tsx" },
    { name: "Cappers", Component: skeletons.CappersSkeleton, page: APP + "cappers/(list)/page.tsx", banner: "src/components/dashboard/cappers-header.tsx" },
    { name: "Dashboard", Component: skeletons.DashboardSkeleton, page: APP + "dashboard/page.tsx", banner: APP + "dashboard/page.tsx" },
  ];
  for (const c of cases) {
    const html = renderToStaticMarkup(createElement(c.Component));
    check(c.name + ": renders the page's banner title", new RegExp("<h1[^>]*>" + c.name + "</h1>").test(html));
    const motto = /motto="([^"]+)"/.exec(read(c.banner))?.[1] ?? "";
    check(c.name + ": same motto as the real banner", motto !== "" && html.includes(motto));
    check(c.name + ": says it is loading", html.includes('role="status"') && html.includes("Loading " + c.name));
  }

  const grid = read("src/components/live/grid-live-board.tsx");
  check("Grid writes the selected game to the URL with replaceState", grid.includes("window.history.replaceState(null,"));
  check("Grid never navigates to change the selected game", !grid.includes("router.replace("));
  check("Grid reads the selection back from the URL", grid.includes('useSearchParams().get("gameId")'));

  if (failures > 0) {
    console.log(failures + " failed");
    process.exit(1);
  }
  console.log("All passed");
}

main();
