// The /picks "⋯" menu floats above every row (floating-menu.tsx, pick-ledger.tsx RowMenu). The regression: each
// row's fade-in animation (picks-skin.css .pk-row, fill-mode both, #510) made every row its own stacking context,
// so the menu - absolutely positioned INSIDE its row - was painted under the rows below it and their odds, badge
// and ⋯ took the clicks. Proof here: the open menu is not inside any row (it is a child of document.body), is
// position: fixed at the trigger, flips above it near the bottom of the screen, its items still run the same server
// actions with the same confirm step, and it closes on a press outside, on Escape and on scroll.
// Pure - no DB (the server actions are stubbed). Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/picks/row-menu-portal-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";
import type { LedgerRow } from "@/components/picks/pick-ledger";
import { floatingMenuPosition } from "@/components/floating-menu";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const calls: string[] = [];
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/picks", {
  updatePickStatusAction: async (id: string, s: string) => (calls.push("status:" + id + ":" + s), { success: true }),
  deletePickAction: async (id: string) => (calls.push("delete:" + id), { success: true }),
  loadOlderPicksAction: async () => ({ rows: [], next: null }),
  reloadOlderPickRowAction: async () => null,
});
// The ledger's MLP rows grade their legs through this action (pick-ledger.tsx MlpLegList).
stub("../../server/actions/parlays", {
  updateLegStatusAction: async () => ({ success: true }),
});

const row = (id: string): LedgerRow => ({
  id,
  sportName: "NFL",
  gameTimeIso: "2099-01-01T18:00:00.000Z",
  label: "Raiders +3",
  tag: "Spread",
  capperId: "c1",
  capperName: "Cap",
  capperInitials: "CA",
  capperRecord: null,
  matchup: "Raiders @ Browns",
  oddsText: "-110",
  unitsText: "1u",
  phase: "live",
  currentStatus: "PENDING",
  liveScore: "16-13",
  resultUnitsText: null,
  consensus: null,
  consensusHref: null,
  enteredLive: false,
});

async function main() {
  console.log("---- placement (pure) ----");
  eq("below the trigger, right edges aligned", floatingMenuPosition({ top: 100, bottom: 132, right: 400 }, { w: 176, h: 200 }, { vw: 1024, vh: 800 }), { top: 136, left: 224 });
  eq("no room below: above the trigger", floatingMenuPosition({ top: 700, bottom: 732, right: 400 }, { w: 176, h: 200 }, { vw: 1024, vh: 800 }), { top: 496, left: 224 });
  eq("phone width, trigger near the left: kept 8px on screen", floatingMenuPosition({ top: 100, bottom: 132, right: 60 }, { w: 176, h: 200 }, { vw: 375, vh: 667 }), { top: 136, left: 8 });

  console.log("---- the menu on jsdom ----");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/picks" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.Node = win.Node;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { RowMenu } = await import("@/components/picks/pick-ledger");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await tick()));
  };
  let refreshed = 0;
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => void refreshed++, back: () => {}, forward: () => {} };

  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root: Root = createRoot(el);
  // Two rows, each its own .pk-row, the second rendered after (on top of) the first.
  await act(() =>
    root.render(
      h(AppRouterContext.Provider, { value: router as never }, [
        h("div", { key: "1", className: "pk-row", id: "row-1" }, h(RowMenu, { row: row("p1") })),
        h("div", { key: "2", className: "pk-row", id: "row-2" }, h(RowMenu, { row: row("p2") })),
      ])
    )
  );
  const trigger = () => win.document.querySelector("#row-1 button[aria-label='More actions']") as HTMLButtonElement;
  const menu = () => win.document.querySelector("[role='menu']") as HTMLElement | null;
  const item = (text: string) => Array.from(win.document.querySelectorAll("[role='menuitem'], button")).find((b) => b.textContent?.startsWith(text)) as HTMLElement | undefined;
  const open = async () => {
    await act(() => void trigger().click());
    await settle();
  };

  await open();
  check("open: a menu is shown", menu() !== null);
  check("...it is NOT inside any row (no row's stacking context can cover it)", menu() !== null && menu()!.closest(".pk-row") === null);
  check("...it is a direct child of document.body (portal)", menu()?.parentElement === win.document.body);
  eq("...fixed, above everything, measured and visible", [menu()?.style.position, menu()?.style.zIndex, menu()?.style.visibility], ["fixed", "1000", "visible"]);
  eq("...trigger says expanded", trigger().getAttribute("aria-expanded"), "true");
  check("...Mark result Win / Loss / Push and Delete pick are there", ["Win", "Loss", "Push", "Delete pick"].every((t) => item(t) !== undefined));

  await act(() => void win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settle();
  check("Escape closes it", menu() === null);

  await open();
  await act(() => void win.document.querySelector("#row-2")!.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true })));
  await settle();
  check("a press outside (on the row below) closes it", menu() === null);

  await open();
  await act(() => void win.dispatchEvent(new win.Event("scroll")));
  await settle();
  check("a scroll closes it", menu() === null);

  await open();
  await act(() => void menu()!.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true })));
  await settle();
  check("a press inside the menu does not close it", menu() !== null);
  await act(() => void item("Win")!.click());
  await settle();
  eq("Win runs the same status action for this row", calls, ["status:p1:WIN"]);
  check("...then the menu closes and the page refreshes", menu() === null && refreshed === 1);

  await open();
  await act(() => void item("Delete pick")!.click());
  await settle();
  check("Delete pick asks first (the same inline confirm)", (menu()?.textContent ?? "").includes("Delete this pick?"));
  eq("...and nothing is deleted yet", calls.length, 1);
  await act(() => void item("Delete")!.click());
  await settle();
  eq("Delete runs the same delete action, by this row's id", calls[1], "delete:p1");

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
