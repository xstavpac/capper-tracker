// "Send to FanDuel": the Worse line chip, its "harder to win" suffix and the banner are for a link carrying two or more
// SENT legs. A one-leg bet (a 1-leg slip, a 2- or 3-leg slip that only sent one, or a slip whose other legs were removed)
// gets none of them; the neutral "Sent as X · pick Y" line stays, and so does a Better line chip.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/parlay/fanduel-single-leg-worse-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { FanDuelLegResult, FanDuelLinkResponse } from "@/lib/parlay/fanduel-link";
import { buildFanDuelBetslipUrl } from "@/lib/parlay/fanduel-link";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : ` -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`}`);
  if (!pass) failures++;
}

const sel = (n: number) => ({ marketId: "42." + n, selectionId: String(1000 + n) });
const worseLeg = (pickId: string, n: number): FanDuelLegResult => ({
  pickId,
  status: "adjusted",
  reason: null,
  pickOdds: -110,
  fanDuelOdds: -110,
  sentLine: { pick: 33.5, fanDuel: 32.5, side: null, worse: true, quality: "worse", delta: -1 },
  warning: null,
  selection: sel(n),
});
const betterLeg: FanDuelLegResult = {
  ...worseLeg("b", 2),
  sentLine: { pick: 6.5, fanDuel: 5.5, side: "Over", worse: false, quality: "better", delta: -1 },
};
const plainLeg = (pickId: string, n: number): FanDuelLegResult => ({ ...worseLeg(pickId, n), status: "matched", sentLine: null });
const notFound = (pickId: string): FanDuelLegResult => ({
  pickId,
  status: "not_found",
  reason: "FanDuel isn't offering this exact line right now.",
  pickOdds: -110,
  fanDuelOdds: null,
  sentLine: null,
  warning: null,
});

async function main() {
  const g = globalThis as Record<string, unknown>;
  const React = await import("react");
  // The component uses the classic JSX runtime, so React must be global before it loads.
  g.React = React;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { LegLine, warnsWorseLine } = await import("@/components/parlay/send-to-fanduel");
  const h = React.createElement;

  console.log("---- warnsWorseLine + LegLine (static) ----");
  check("1 sent leg: no warning", warnsWorseLine(1), false);
  check("2 sent legs: warning", warnsWorseLine(2), true);
  check("0 sent legs: nothing to warn about", warnsWorseLine(0), false);

  const render = (leg: FanDuelLegResult, warnWorse?: boolean) =>
    renderToStaticMarkup(h(LegLine, { leg, betDetail: "Team +33.5", onRemove: () => {}, warnWorse }));
  const multi = render(worseLeg("a", 1), true);
  check("multi-leg: Worse line chip shown", multi.includes("Worse line"), true);
  check("multi-leg: harder-to-win suffix shown", multi.includes("harder to win than your pick"), true);
  const single = render(worseLeg("a", 1), false);
  check("single-leg: no Worse line chip", single.includes("Worse line"), false);
  check("single-leg: no harder-to-win suffix", single.includes("harder to win"), false);
  check("single-leg: still says what was sent", single.includes("Sent as +32.5") && single.includes("pick +33.5"), true);
  check("default (prop omitted) keeps the multi-leg behaviour", render(worseLeg("a", 1)).includes("Worse line"), true);
  const better = render(betterLeg, false);
  check("single-leg: a Better line chip is untouched", better.includes("Better line") && better.includes("easier to win than your pick"), true);

  console.log("---- the panel on jsdom ----");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/parlay" });
  const win = dom.window;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  let response: FanDuelLinkResponse = { url: null, legs: [] };
  g.fetch = async () => new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } });
  const { createRoot } = await import("react-dom/client");
  const { SendToFanDuel } = await import("@/components/parlay/send-to-fanduel");
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await tick()));
  };
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root: Root = createRoot(el);
  const text = () => el.textContent ?? "";
  const button = (pred: (b: HTMLButtonElement) => boolean) => Array.from(el.querySelectorAll("button")).find(pred) as HTMLButtonElement | undefined;
  const click = async (b: HTMLElement | undefined) => {
    await act(() => void b!.click());
    await settle();
  };
  const sendWith = async (res: FanDuelLinkResponse, legs: { pickId: string; betDetail: string }[]) => {
    response = res;
    // An empty slip first: a new legs key clears the previous case's result and removals.
    await act(() => root.render(h(SendToFanDuel, { legs: [] })));
    await act(() => root.render(h(SendToFanDuel, { legs })));
    await settle();
    await click(button((b) => b.textContent === "Send to FanDuel" || b.textContent === "Check FanDuel again"));
  };
  const warned = () => ({ chip: text().includes("Worse line"), suffix: text().includes("harder to win than your pick"), banner: text().includes("going at a line") });
  const NONE = { chip: false, suffix: false, banner: false };
  const ALL = { chip: true, suffix: true, banner: true };

  await sendWith({ url: buildFanDuelBetslipUrl([sel(1)]), legs: [worseLeg("a", 1)] }, [{ pickId: "a", betDetail: "Leg A +33.5" }]);
  check("1-leg slip, worse line: no chip, suffix or banner", warned(), NONE);
  check("...the neutral Sent as line stays", text().includes("Sent as +32.5"), true);

  const twoLegs = [
    { pickId: "a", betDetail: "Leg A +33.5" },
    { pickId: "b", betDetail: "Leg B ML" },
  ];
  await sendWith({ url: buildFanDuelBetslipUrl([sel(1)]), legs: [worseLeg("a", 1), notFound("b")] }, twoLegs);
  check("2-leg slip that sends one: no chip, suffix or banner", warned(), NONE);

  await sendWith({ url: buildFanDuelBetslipUrl([sel(1), sel(2)]), legs: [worseLeg("a", 1), plainLeg("b", 2)] }, twoLegs);
  check("2 legs sent, one worse: chip, suffix and banner", warned(), ALL);
  check("...banner counts 1 leg", text().includes("1 leg is going at a line that is harder to win than your pick."), true);

  await click(button((b) => b.getAttribute("aria-label") === "Remove Leg B ML from this slip"));
  check("removing B leaves a one-leg link: warning gone", warned(), NONE);
  await click(button((b) => b.textContent === "Undo"));
  check("Undo: two legs again, warning back", warned(), ALL);

  // Three legs selected, one sent: the count is the legs actually sent, never the ones selected or listed.
  const threeLegs = [...twoLegs, { pickId: "c", betDetail: "Leg C Under 3.5" }];
  await sendWith({ url: buildFanDuelBetslipUrl([sel(1)]), legs: [worseLeg("a", 1), notFound("b"), notFound("c")] }, threeLegs);
  check("3 selected, 1 sent (2 unavailable): no chip, suffix or banner", warned(), NONE);
  check("...the header says 1 of 3", text().includes("On FanDuel · 1 of 3 legs"), true);

  await sendWith({ url: buildFanDuelBetslipUrl([sel(1), sel(2), sel(3)]), legs: [worseLeg("a", 1), plainLeg("b", 2), plainLeg("c", 3)] }, threeLegs);
  check("3 selected, 3 sent, one worse: chip, suffix and banner", warned(), ALL);
  await click(button((b) => b.getAttribute("aria-label") === "Remove Leg B ML from this slip"));
  check("...B removed, 2 sent: still warned", warned(), ALL);
  await click(button((b) => b.getAttribute("aria-label") === "Remove Leg C Under 3.5 from this slip"));
  check("...C removed too, 1 sent: no chip, suffix or banner", warned(), NONE);

  await sendWith({ url: buildFanDuelBetslipUrl([sel(1), sel(2)]), legs: [worseLeg("a", 1), plainLeg("b", 2), notFound("c")] }, threeLegs);
  check("3 selected, 2 sent (1 unavailable), one worse: warned", warned(), ALL);
  await click(button((b) => b.getAttribute("aria-label") === "Remove Leg B ML from this slip"));
  check("...B removed, 1 sent + 1 unavailable: no chip, suffix or banner", warned(), NONE);

  await act(() => root.unmount());
  if (failures > 0) {
    console.log(failures + " check(s) failed");
    process.exit(1);
  }
  console.log("all checks passed");
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
