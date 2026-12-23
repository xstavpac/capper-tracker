// The +EV badge's "Checked" line (ev-badge.tsx) renders the same text on the server and on the browser's first pass:
// Eastern, ", " between date and time, whatever zone the process runs in. It used to be a plain toLocaleString, which
// wrote the server's zone (UTC on Vercel) and Safari's own "at" joiner - React #425/#422 on /live, Dec 23.
// Run with:
//   npx tsx src/components/picks/ev-badge-checked-time-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EvBadge } from "@/components/picks/ev-badge";
import type { EvBadgeData } from "@/lib/ev-badge";

// The repo's tsx run compiles JSX to React.createElement, so the component needs React in scope (as the other render tests do).
(globalThis as unknown as { React: typeof React }).React = React;

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const ev: EvBadgeData = {
  status: "positive",
  importPct: 4.04,
  currentPct: 4.04,
  fairProb: 0.61,
  source: "consensus",
  checkedAt: "2026-12-22T23:57:00.000Z",
  sharpLine: null,
  sharpOdds: null,
  betType: "MONEYLINE",
  line: null,
};

function checkedLine(html: string): string | null {
  const m = /Checked (?:<!-- -->)?([^<]*)/.exec(html);
  return m ? m[1] : null;
}

for (const tz of ["UTC", "America/Chicago", "Australia/Sydney"]) {
  process.env.TZ = tz;
  const html = renderToStaticMarkup(createElement(EvBadge, { ev }));
  check(`server text with the process in ${tz}`, checkedLine(html), "Dec 22, 6:57 PM EST");
}

check("no checked time: no Checked line", renderToStaticMarkup(createElement(EvBadge, { ev: { ...ev, checkedAt: null } })).includes("Checked"), false);
check("a bad time: no Checked line", renderToStaticMarkup(createElement(EvBadge, { ev: { ...ev, checkedAt: "not a date" } })).includes("Checked"), false);

const src = readFileSync(join(process.cwd(), "src/components/picks/ev-badge.tsx"), "utf8");
check("ev-badge.tsx has no zone-less toLocaleString", /toLocale(Date|Time)?String\(/.test(src), false);

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
if (failures > 0) process.exit(1);
