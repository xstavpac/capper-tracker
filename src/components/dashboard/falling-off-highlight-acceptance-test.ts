// Falling off (FormPanel, capper-panel.tsx): the panel is a stack of capper cards with their numbers (no
// chart). #1 is highlighted at first, and a card moves the highlight - the card's tint, the footer
// sentence and "View trend" all follow it. Every capper keeps their own color throughout. The real component is rendered on a jsdom document.
// Run: npx tsx src/components/dashboard/falling-off-highlight-acceptance-test.ts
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
];
const OWN = ["#DC2626", "#2563EB", "#F59E0B", "#7C3AED", "#10B981"];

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

  const buttons = () => Array.from(container.querySelectorAll("ol button"));
  const pressed = () => buttons().map((b) => b.getAttribute("aria-pressed"));
  // The highlighted card is the one with a shadow (and a stronger tint).
  const tinted = () => buttons().map((b) => (b as HTMLElement).style.boxShadow !== "");
  const edges = () => buttons().map((b) => (b as HTMLElement).style.borderLeftColor);
  const swatches = () => buttons().map((b) => (b.firstElementChild as HTMLElement).style.backgroundColor);
  const rgb = (hex: string) => "rgb(" + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ") + ")";
  const footer = () => container.querySelector("section > div:last-child");
  const footerName = () => footer()?.querySelector("p span")?.textContent;
  const footerText = () => footer()?.querySelector("p")?.textContent;
  const trendHref = () => footer()?.querySelector("a")?.getAttribute("href");

  await render(ROWS);

  console.log("########## 1. Default: #1 (the biggest drop) is highlighted ##########");
  expect("no chart: no lines, dots or plot", [container.querySelectorAll("svg polyline").length, container.querySelectorAll('[role="img"]').length], [0, 0]);
  expect("one card per capper, in rank order, with full names", buttons().map((b) => [b.tagName, b.getAttribute("type"), b.children[1].textContent, b.getAttribute("title")]), ROWS.map((r) => ["BUTTON", "button", r.name, r.name]));
  expect("no card is a link", container.querySelectorAll("ol a").length, 0);
  expect("#1's card is pressed and stands out", [pressed(), tinted()], [["true", "false", "false", "false", "false"], [true, false, false, false, false]]);
  expect("each card's left edge and dot are its own color", [edges(), swatches()], [OWN.map(rgb), OWN.map(rgb)]);
  expect("a card shows the two win rates, then the drop", [buttons()[0].children[2].textContent, buttons()[0].children[3].textContent], ["71% → 30%", "−58%"]);
  expect("each drop shows once", Array.from(container.querySelectorAll("button span")).map((s) => s.textContent).filter((t) => /^−\d+%$/.test(t ?? "")), ["−58%", "−50%", "−45%", "−42%", "−33%"]);
  expect("a card reads out in full", buttons()[0].getAttribute("aria-label"), "Alpha Picks down 58%, 71% → 30%");
  expect("footer names #1", [footerName(), footerText(), trendHref()], ["Alpha Picks", "Alpha Picks is down 58% from their normal 71%", "/cappers/c1"]);

  console.log("\n########## 2. Clicking a card moves the highlight ##########");
  await click(buttons()[2]);
  expect("the clicked card is pressed and stands out", [pressed(), tinted()], [["false", "false", "true", "false", "false"], [false, false, true, false, false]]);
  expect("the card colors stay put", swatches(), OWN.map(rgb));
  expect("the footer names the clicked capper", [footerName(), footerText(), trendHref()], ["Charlie Locks", "Charlie Locks is down 45% from their normal 55%", "/cappers/c3"]);

  console.log("\n########## 3. A new render without the picked capper falls back to #1 ##########");
  await render(ROWS.filter((r) => r.capperId !== "c3"));
  expect("#1 is highlighted again", [pressed(), footerName(), trendHref()], [["true", "false", "false", "false"], "Alpha Picks", "/cappers/c1"]);

  await React.act(async () => root.unmount());
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
