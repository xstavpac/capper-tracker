// Falling off's chart (FormPanel, capper-panel.tsx): which line is highlighted, and that a legend card
// moves the highlight - the line's weight, the end dot, the start dot, the card's tint, the footer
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

  const lines = () => Array.from(container.querySelectorAll("polyline[data-series]"));
  const style = (id: string) => {
    const l = container.querySelector(`polyline[data-series="${id}"]`);
    return [l?.getAttribute("stroke"), l?.getAttribute("stroke-width"), l?.getAttribute("stroke-opacity")];
  };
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
  const endDot = () => container.querySelector("[data-end-dot]");
  const startDot = () => container.querySelector("[data-start-dot]") as HTMLElement | null;

  await render(ROWS);

  console.log("########## 1. Default: #1 (the biggest drop) is highlighted ##########");
  expect("one line per capper", lines().length, 5);
  expect("#1's line: its own color, 3px, opaque", style("c1"), [OWN[0], "3", "1"]);
  expect(
    "the others: their own color, 2px, 85% opacity",
    ["c2", "c3", "c4", "c5"].map(style),
    [1, 2, 3, 4].map((i) => [OWN[i], "2", "0.85"])
  );
  expect("the highlighted line is drawn last (on top)", lines().at(-1)?.getAttribute("data-series"), "c1");
  expect("a dot on every pick of every line (10 each)", container.querySelectorAll("[data-dot]").length, 50);
  expect("an end dot on the highlighted line, in its color", [endDot()?.getAttribute("data-end-dot"), (endDot() as HTMLElement).style.backgroundColor, container.querySelectorAll("[data-end-dot]").length], ["c1", rgb(OWN[0]), 1]);
  expect("one shared start dot, in the highlighted capper's color", [container.querySelectorAll("[data-start-dot]").length, startDot()?.style.backgroundColor], [1, rgb(OWN[0])]);
  expect("legend cards are buttons, one per capper, in rank order, with full names", buttons().map((b) => [b.tagName, b.getAttribute("type"), b.children[1].textContent, b.getAttribute("title")]), ROWS.map((r) => ["BUTTON", "button", r.name, r.name]));
  expect("no legend card is a link", container.querySelectorAll("ol a").length, 0);
  expect("#1's card is pressed and stands out", [pressed(), tinted()], [["true", "false", "false", "false", "false"], [true, false, false, false, false]]);
  expect("each card's left edge and dot are its line's color", [edges(), swatches()], [OWN.map(rgb), OWN.map(rgb)]);
  expect("a card keeps the relative drop and the two win rates", buttons()[0].children[2].textContent, "−58%71% → 30%");
  expect("the axis starts at 0%", container.querySelector('[role="img"]')?.textContent?.includes("0%"), true);
  expect("no badge or end label on the chart: the drops are only on the cards", Array.from(container.querySelectorAll("span")).filter((s) => ROWS.some((r) => s.textContent === "−" + Math.abs(r.pct) + "%") && !s.closest("button")).length, 0);
  expect("...where each shows once", Array.from(container.querySelectorAll("button span")).map((s) => s.textContent).filter((t) => /^−\d+%$/.test(t ?? "")), ["−58%", "−50%", "−45%", "−42%", "−33%"]);
  expect("footer names #1", [footerName(), footerText(), trendHref()], ["Alpha Picks", "Alpha Picks is down 58% from their normal 71%", "/cappers/c1"]);

  console.log("\n########## 2. Clicking a legend row moves the highlight ##########");
  await click(buttons()[2]);
  expect("the clicked capper's line takes the highlight weight, in its own color", style("c3"), [OWN[2], "3", "1"]);
  expect("#1's line drops to the normal weight", style("c1"), [OWN[0], "2", "0.85"]);
  expect("the rest are unchanged", ["c2", "c4", "c5"].map(style), [1, 3, 4].map((i) => [OWN[i], "2", "0.85"]));
  expect("exactly one line is highlighted", lines().filter((l) => l.getAttribute("stroke-width") === "3").length, 1);
  expect("it is drawn on top", lines().at(-1)?.getAttribute("data-series"), "c3");
  expect("the end dot moves to it", [endDot()?.getAttribute("data-end-dot"), container.querySelectorAll("[data-end-dot]").length], ["c3", 1]);
  expect("the start dot takes its color", startDot()?.style.backgroundColor, rgb(OWN[2]));
  expect("the card highlight moves with it", [pressed(), tinted()], [["false", "false", "true", "false", "false"], [false, false, true, false, false]]);
  expect("the card colors stay put", swatches(), OWN.map(rgb));
  expect("the footer names the highlighted capper", [footerName(), footerText(), trendHref()], ["Charlie Locks", "Charlie Locks is down 45% from their normal 55%", "/cappers/c3"]);

  console.log("\n########## 3. A new render without the picked capper falls back to #1 ##########");
  await render(ROWS.filter((r) => r.capperId !== "c3"));
  expect("#1 is highlighted again", [style("c1"), pressed(), footerName(), trendHref()], [[OWN[0], "3", "1"], ["true", "false", "false", "false"], "Alpha Picks", "/cappers/c1"]);

  await React.act(async () => root.unmount());
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
