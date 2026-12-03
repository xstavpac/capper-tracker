// Delete a pick from the capper page (recent-pick-row.tsx): every row of the capper's pick list - pending or graded -
// ends in the SAME "⋯" menu as /picks (pick-ledger.tsx RowMenu, in its portal: floating-menu.tsx), with the same
// Mark result items and the same Delete pick confirm, calling the same server action (deletePickAction, by the
// pick's id; the action scopes it to the signed-in user). After the delete the page is refreshed (router.refresh),
// as /picks does, so the capper's record, stats and tiles re-render from the server.
// Pure - no DB (the server actions are stubbed). Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/dashboard/capper-profile-delete-pick-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Root } from "react-dom/client";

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

const pick = (id: string, status: "PENDING" | "WIN") =>
  ({
    id,
    sport: "NFL",
    awayTeam: "Raiders",
    homeTeam: "Browns",
    betDetail: "Raiders +3",
    betType: "SPREAD",
    line: 3,
    odds: -110,
    units: 1,
    gameTime: new Date("2099-01-01T18:00:00.000Z"),
    status,
  }) as never;

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/cappers/c1" });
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
  const { RecentPickRow } = await import("@/components/dashboard/recent-pick-row");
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
  await act(() =>
    root.render(
      h(AppRouterContext.Provider, { value: router as never }, [
        h("div", { key: "1", id: "pending" }, h(RecentPickRow, { pick: pick("pend1", "PENDING") })),
        h("div", { key: "2", id: "graded" }, h(RecentPickRow, { pick: pick("win1", "WIN") })),
      ])
    )
  );
  const trigger = (rowId: string) => win.document.querySelector("#" + rowId + " button[aria-label='More actions']") as HTMLButtonElement | null;
  const menu = () => win.document.querySelector("[role='menu']") as HTMLElement | null;
  // Inside the open menu when there is one (a pending row also has its own inline Win / Loss / Push).
  const btn = (text: string) => Array.from((menu() ?? win.document).querySelectorAll("button")).find((b) => b.textContent?.startsWith(text)) as HTMLElement | undefined;
  const click = async (b: HTMLElement | null | undefined) => {
    await act(() => void b!.click());
    await settle();
  };

  check("a pending row has the ⋯ menu", trigger("pending") !== null);
  check("...and keeps its Win / Loss / Push grading buttons", (win.document.querySelector("#pending")?.textContent ?? "").includes("Win"));
  check("a graded row has the ⋯ menu too", trigger("graded") !== null);

  await click(trigger("graded"));
  check("the menu opens in the portal (a child of document.body), like /picks", menu()?.parentElement === win.document.body);
  check("...with the same items: Mark result + Delete pick", ["Win (current)", "Loss", "Push", "Delete pick"].every((t) => btn(t) !== undefined));

  await click(btn("Delete pick"));
  check("Delete pick asks first (the same confirm)", (menu()?.textContent ?? "").includes("Delete this pick?"));
  eq("...nothing deleted before confirming", calls, []);
  await click(btn("Cancel"));
  check("Cancel goes back to the menu, nothing deleted", btn("Delete pick") !== undefined && calls.length === 0);
  await click(btn("Delete pick"));
  await click(Array.from(win.document.querySelectorAll("button")).find((b) => b.textContent === "Delete"));
  eq("Delete calls the same server action with this pick's id", calls, ["delete:win1"]);
  check("...the menu closes and the page refreshes (records / stats / tiles re-render)", menu() === null && refreshed === 1);

  await click(trigger("pending"));
  await click(btn("Loss"));
  eq("Mark result from the capper page uses the same status action", calls[1], "status:pend1:LOSS");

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
