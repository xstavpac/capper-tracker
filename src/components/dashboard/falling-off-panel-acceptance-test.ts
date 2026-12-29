// Falling off (FormPanel, capper-panel.tsx): a stack of capper cards with their numbers, biggest drop
// first. Five show; the footer's "See more" opens up to five more in place. Each card opens that
// capper's page. No chart, no "View trend". The real component is rendered on a jsdom document.
// Run: npx tsx src/components/dashboard/falling-off-panel-acceptance-test.ts
// Exits non-zero if any assertion fails.

import { JSDOM } from "jsdom";
import type { FallingEntry } from "@/lib/cappers-panels";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  console.log(`${a === e ? "PASS" : "FAIL"}: ${label}${a === e ? "" : `  got ${a}, expected ${e}`}`);
  if (a !== e) failures++;
}

// 3 wins in the last 10 for every capper, in a different order each, against a different norm. No drop lands
// on a y-axis tick label (multiples of 20 here), which reads the same as a drop.
const row = (n: number, name: string, baseline: number, pct: number, wins: number[]): FallingEntry => ({
  capperId: "c" + n,
  name,
  colorTag: null,
  pct,
  pts: Math.round((0.3 - baseline) * 100),
  baseline,
  results: Array.from({ length: 10 }, (_, i) => wins.includes(i)),
});
const ROWS: FallingEntry[] = [
  row(1, "Alpha Picks", 0.71, -58, [0, 1, 2]),
  row(2, "Bravo Bets", 0.6, -50, [0, 4, 9]),
  row(3, "Charlie Locks", 0.55, -45, [2, 3, 8]),
  row(4, "Delta Plays", 0.52, -42, [1, 5, 6]),
  row(5, "Echo Edge", 0.45, -33, [7, 8, 9]),
  row(6, "Foxtrot Fades", 0.44, -32, [0, 5, 9]),
  row(7, "Golf Grinders", 0.43, -30, [1, 2, 3]),
];
const OWN = ["#DC2626", "#2563EB", "#F59E0B", "#7C3AED", "#10B981", "#DB2777", "#0891B2"];

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/dashboard" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const React = await import("react");
  // tsx compiles the components' JSX to React.createElement (tsconfig "jsx": "preserve"), with no import of its own.
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { FormPanel } = await import("./capper-panel");
  const h = React.createElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };

  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container);
  const render = (rows: FallingEntry[]) =>
    React.act(async () => {
      root.render(h(AppRouterContext.Provider, { value: router as never }, h(FormPanel, { panel: "falling", rows })));
      await tick();
    });
  const click = (el: Element | undefined) =>
    React.act(async () => {
      (el as HTMLElement | undefined)?.click();
      await tick();
    });

  const cards = () => Array.from(container.querySelectorAll("section ol > li > a"));
  const shown = (a: Element) => !a.closest(".invisible");
  const edges = () => cards().map((a) => (a as HTMLElement).style.borderLeftColor);
  const rgb = (hex: string) => "rgb(" + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ") + ")";
  const footer = () => container.querySelector("section > div:last-child");
  const seeMore = () => footer()?.querySelector("button") as HTMLButtonElement | null;

  await render(ROWS);

  console.log("########## 1. Five cards, See more for the rest ##########");
  expect("no chart", [container.querySelectorAll("svg polyline").length, container.querySelectorAll('[role="img"]').length], [0, 0]);
  expect("a card per capper, in rank order, with full names", cards().map((a) => [a.children[1].textContent, a.getAttribute("title")]), ROWS.map((r) => [r.name, r.name]));
  expect("each card opens its capper's page", cards().map((a) => a.getAttribute("href")), ROWS.map((r) => "/cappers/" + r.capperId));
  expect("the first five show, the rest wait behind See more", cards().map(shown), [true, true, true, true, true, false, false]);
  expect("each card has its own color", edges(), OWN.map(rgb));
  expect("a card shows the two win rates, then the drop", [cards()[0].children[2].textContent, cards()[0].children[3].textContent], ["71% → 30%", "−58%"]);
  expect("a card reads out in full", cards()[0].getAttribute("aria-label"), "Alpha Picks down 58%, 71% → 30%");
  expect("the footer is only See more: no View trend, no sentence", [seeMore()?.textContent, footer()?.querySelectorAll("a").length, footer()?.querySelector("p")], ["See more", 0, null]);
  expect("See more starts shut", seeMore()?.getAttribute("aria-expanded"), "false");

  console.log("\n########## 2. See more opens the rest; Show less shuts them ##########");
  await click(seeMore() ?? undefined);
  expect("all seven show", cards().map(shown), ROWS.map(() => true));
  expect("the button now reads Show less", [seeMore()?.textContent, seeMore()?.getAttribute("aria-expanded")], ["Show less", "true"]);
  await click(seeMore() ?? undefined);
  expect("shut again", cards().map(shown), [true, true, true, true, true, false, false]);

  console.log("\n########## 3. Five or fewer: no See more, no footer ##########");
  await render(ROWS.slice(0, 5));
  expect("five cards, all showing", cards().map(shown), [true, true, true, true, true]);
  expect("no footer", container.querySelectorAll("section > div").length, 2);

  await React.act(async () => root.unmount());
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
