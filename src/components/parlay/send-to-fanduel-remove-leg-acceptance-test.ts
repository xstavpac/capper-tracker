// Remove a leg from a generated parlay's FanDuel result (send-to-fanduel.tsx): every leg, sent or not, has an X
// that takes it out of THIS slip only. The betslip link and "Open FanDuel" are rebuilt from the legs left, in the
// browser - no new request (the fake fetch counts calls) - the worse-line banner and the same-game notice are
// recounted, Undo puts a leg back, and with every leg removed "Open FanDuel" is disabled with a short message.
// Nothing about the stored pick changes (the only request is the one tap on Send to FanDuel).
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/parlay/send-to-fanduel-remove-leg-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { FanDuelLegResult, FanDuelLinkResponse } from "@/lib/parlay/fanduel-link";
import { buildFanDuelBetslipUrl } from "@/lib/parlay/fanduel-link";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const sel = (n: number) => ({ marketId: "42." + n, selectionId: String(1000 + n) });
const sentLeg = (pickId: string, n: number, worse = false): FanDuelLegResult => ({
  pickId,
  status: worse ? "adjusted" : "matched",
  reason: null,
  pickOdds: -110,
  fanDuelOdds: -110,
  sentLine: worse ? { pick: 6.5, fanDuel: 7.5, side: "Over", worse: true, quality: "worse", delta: 1 } : null,
  warning: null,
  selection: sel(n),
});
const RESPONSE: FanDuelLinkResponse = {
  url: buildFanDuelBetslipUrl([sel(1), sel(2), sel(3)]),
  legs: [
    sentLeg("a", 1, true),
    sentLeg("b", 2, true),
    sentLeg("c", 3),
    { pickId: "d", status: "not_found", reason: "FanDuel isn't offering this exact line right now.", pickOdds: -110, fanDuelOdds: null, sentLine: null, warning: null },
  ],
};
const LEGS = [
  { pickId: "a", betDetail: "Leg A Over 6.5", gameId: "g1", gameLabel: "Game 1" },
  { pickId: "b", betDetail: "Leg B Over 6.5", gameId: "g1", gameLabel: "Game 1" },
  { pickId: "c", betDetail: "Leg C ML", gameId: "g2", gameLabel: "Game 2" },
  { pickId: "d", betDetail: "Leg D Under 3.5", gameId: "g3", gameLabel: "Game 3" },
];

async function main() {
  const { remainingSlip } = await import("@/components/parlay/send-to-fanduel");
  console.log("---- remainingSlip (pure) ----");
  eq("nothing removed: the server's own link", remainingSlip(RESPONSE, new Set()).url, RESPONSE.url);
  eq("a removed: rebuilt from b + c, in order", remainingSlip(RESPONSE, new Set(["a"])).url, buildFanDuelBetslipUrl([sel(2), sel(3)]));
  eq("a not-sent leg removed: link unchanged in content", remainingSlip(RESPONSE, new Set(["d"])).url, buildFanDuelBetslipUrl([sel(1), sel(2), sel(3)]));
  eq("every sent leg removed: no link", remainingSlip(RESPONSE, new Set(["a", "b", "c"])).url, null);
  const noIds = { ...RESPONSE, legs: RESPONSE.legs.map((l) => ({ ...l, selection: undefined })) };
  eq("a response without ids: no rebuilt link (never one missing a leg)", remainingSlip(noIds, new Set(["a"])).url, null);

  console.log("---- the panel on jsdom ----");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/parlay" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  let requests = 0;
  g.fetch = async () => {
    requests++;
    return new Response(JSON.stringify(RESPONSE), { status: 200, headers: { "content-type": "application/json" } });
  };
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { SendToFanDuel } = await import("@/components/parlay/send-to-fanduel");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await tick()));
  };
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root: Root = createRoot(el);
  await act(() => root.render(h(SendToFanDuel, { legs: LEGS })));

  const text = () => el.textContent ?? "";
  const button = (pred: (b: HTMLButtonElement) => boolean) => Array.from(el.querySelectorAll("button")).find(pred) as HTMLButtonElement | undefined;
  const click = async (b: HTMLElement | undefined) => {
    await act(() => void b!.click());
    await settle();
  };
  const openHref = () => (el.querySelector("a[href]") as HTMLAnchorElement | null)?.getAttribute("href") ?? null;
  const removeBtn = (detail: string) => button((b) => b.getAttribute("aria-label") === "Remove " + detail + " from this slip");

  await click(button((b) => b.textContent === "Send to FanDuel"));
  eq("one request for the send", requests, 1);
  eq("every leg, sent and not sent, has an X", LEGS.map((l) => removeBtn(l.betDetail) !== undefined), [true, true, true, true]);
  check("banner: 2 legs harder to win", text().includes("2 legs are going at a line that is harder to win than your pick."));
  check("same-game notice not shown while both Game 1 legs are sent", !text().includes("Same-game legs not fully sent"));
  eq("link holds the three sent legs", openHref(), RESPONSE.url);

  await click(removeBtn("Leg A Over 6.5"));
  eq("removing A: no new request", requests, 1);
  eq("...link rebuilt from B + C", openHref(), buildFanDuelBetslipUrl([sel(2), sel(3)]));
  check("...banner recounted to 1 leg", text().includes("1 leg is going at a line that is harder to win than your pick."));
  check("...A listed under Removed with an Undo", text().includes("Removed from this slip · 1") && button((b) => b.textContent === "Undo") !== undefined);
  check("...the header counts the legs left", text().includes("On FanDuel · 2 of 3 legs"));
  check("...a removed leg is out of the same-game count too (B alone on Game 1 is not 'broken')", !text().includes("Same-game legs not fully sent"));

  await click(button((b) => b.textContent === "Undo"));
  eq("Undo: A back in the link", openHref(), RESPONSE.url);
  check("Undo: banner back to 2", text().includes("2 legs are going"));
  check("Undo: Removed list gone", !text().includes("Removed from this slip"));

  for (const l of LEGS) await click(removeBtn(l.betDetail));
  eq("every leg removed: still no new request", requests, 1);
  eq("...no live FanDuel link", openHref(), null);
  const disabledOpen = button((b) => b.textContent === "Open FanDuel");
  check("...Open FanDuel shown disabled", disabledOpen !== undefined && disabledOpen.disabled);
  check("...with a short empty message", text().includes("Every leg is removed — undo one to open FanDuel."));
  check("...no banner left", !text().includes("harder to win"));

  // A new parlay (different legs) starts with nothing removed.
  await act(() => root.render(h(SendToFanDuel, { legs: LEGS.slice(0, 2) })));
  await settle();
  check("new legs: the old result and removals are cleared", !text().includes("Removed from this slip") && button((b) => b.textContent === "Send to FanDuel") !== undefined);

  await act(() => root.unmount());
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed");
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
