// Proof for the My Parlays panel (my-parlays-panel.tsx) and its button, mounted in a DOM with the real providers:
// the big picture tiles and slot bar, the summary lines and tap-to-highlight, Open | Settled, delete, and the
// Eligible picks unused tile (read once per open). The server actions are stubbed. Pure: no DB.
// Run with:
//   npx tsx src/components/parlay/my-parlays-panel-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { Ticket, TicketLeg } from "@/lib/parlay/my-parlays";
import type { MyParlaysData } from "@/components/parlay/my-parlays-context";
import type { ExpanderPick } from "@/components/live/game-picks-expander";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const FUTURE = "2099-01-01T18:00:00.000Z";
const PAST = "2020-01-01T18:00:00.000Z";
const NFL = { eventId: "nfl1", leagueName: "NFL", homeTeam: "Chicago Bears", awayTeam: "Green Bay Packers", gameTime: FUTURE };
const NBA = { eventId: "nba1", leagueName: "NBA", homeTeam: "Los Angeles Lakers", awayTeam: "Boston Celtics", gameTime: FUTURE };
let id = 0;
const leg = (g: typeof NFL, betType: string, betDetail: string, line: number | null = null, pickId: string | null = null): TicketLeg => ({
  id: "l" + ++id, legIndex: 0, pickId, betKey: "", ...g, betType, period: "FULL_GAME", betDetail, line, odds: -110, lineAdjusted: false, pickedSide: null, playerName: null, propMarket: null,
});
const ticket = (n: number, legs: TicketLeg[]): Ticket => ({ id: "t" + n, number: n, sentAt: FUTURE, mode: "STANDARD", legs: legs.map((l, i) => ({ ...l, legIndex: i })) });

const TICKETS: Ticket[] = [
  ticket(4, [leg({ ...NFL, gameTime: PAST }, "MONEYLINE", "Bears ML", null, "won-pick")]),
  ticket(3, [leg(NFL, "SPREAD", "Packers +3.5", 3.5)]),
  ticket(2, [leg(NFL, "MONEYLINE", "Bears ML"), leg(NBA, "TOTAL", "Over 220.5", 220.5)]),
  ticket(1, [leg(NFL, "MONEYLINE", "Bears ML"), leg(NBA, "MONEYLINE", "Lakers ML")]),
];
const INITIAL: MyParlaysData = { tickets: TICKETS, maxNumber: 4, pickStatuses: { "won-pick": "WIN" }, ownStatuses: {} };

const deleted: string[] = [];
const eligibleCalls: unknown[][] = [];
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });
stub("../../server/actions/my-parlays", {
  getMyParlaysAction: async () => ({ ...INITIAL, tickets: INITIAL.tickets.filter((t) => !deleted.includes(t.id)) }),
  deleteSentParlayAction: async (tid: string) => {
    deleted.push(tid);
    return { ok: true };
  },
  saveSentParlayAction: async () => ({ ok: false, error: "not used" }),
  getEligibleUnusedAction: async (...args: unknown[]) => {
    eligibleCalls.push(args);
    return { minWinPct: 55, count: 2, items: [] };
  },
});

async function main() {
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
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { ParlayPoolProvider, useParlayPool } = await import("./parlay-pool-context");
  const { MyParlaysProvider } = await import("./my-parlays-provider");
  const { MyParlaysButton } = await import("./my-parlays-button");
  const { MyParlaysPanel } = await import("./my-parlays-panel");
  const h = React.createElement;
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };

  let pool!: ReturnType<typeof useParlayPool>;
  function Probe() {
    pool = useParlayPool();
    return null;
  }
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root = createRoot(el);
  await act(() =>
    root.render(h(ParlayPoolProvider, { userId: "u1", children: null }, h(MyParlaysProvider, { initial: INITIAL, children: null }, h(Probe), h(MyParlaysButton), h(MyParlaysPanel, { leagues: ["NFL", "NBA"] }))))
  );
  await settle();

  const $ = (sel: string) => win.document.querySelector(sel) as HTMLElement | null;
  const $$ = (sel: string) => Array.from(win.document.querySelectorAll(sel)) as HTMLElement[];
  const text = (sel: string) => $(sel)?.textContent ?? null;
  const click = (e: HTMLElement | null) => act(() => void e!.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));

  // --- the button ---
  check("button: 3 open tickets (#4 is settled: its game is long over)", text("[data-my-parlays-button]")?.startsWith("My Parlays (3)"), true);
  check("button: Heavy on Bears ML (2 of 3)", text("[data-heavy-on]"), "Heavy on Bears ML");
  check("panel closed at first", $("[data-my-parlays-panel]"), null);

  // A slip pick no ticket has (the Celtics ML) and one a ticket has (Lakers ML).
  const slip = (pickId: string, detail: string): ExpanderPick =>
    ({
      pickId, capperId: "c", capperName: "C", capperColorTag: null, capperIsFavorite: false, category: null, leagueName: "NBA", gameId: NBA.eventId, gameLabel: "Boston Celtics @ Los Angeles Lakers",
      betDetail: detail, odds: -110, units: 1, status: "PENDING", betType: "MONEYLINE", period: "FULL_GAME", rawBetDetail: detail, propMarket: null, line: null,
      homeTeam: NBA.homeTeam, awayTeam: NBA.awayTeam, gameTime: FUTURE, teamGroup: "HOME", teamLabel: "", teamColor: null, datePosted: FUTURE,
    }) as unknown as ExpanderPick;
  await act(() => {
    pool.togglePick(slip("s-celtics", "Celtics ML"));
    pool.togglePick(slip("s-lakers", "Lakers ML"));
  });

  await click($("[data-my-parlays-button]"));
  check("panel opens", !!$("[data-my-parlays-panel]"), true);

  // --- (1) the big picture ---
  const tile = (k: string) => $(`[data-hero-tile="${k}"]`)?.textContent;
  check("tile: open tickets", tile("open"), "Open tickets3");
  check("tile: unique legs 4 of 5, no Heavy overlap (0.8)", tile("unique"), "Unique legs4 of 5");
  check("tile: most riding on", tile("risk"), "Most riding onBears ML2 of 3 parlays would lose");
  check("tile: hedges 1 pair", tile("hedges"), "Hedges1 pair");
  check("tile: eligible picks unused (from the server)", tile("unused"), "Eligible picks unused2");
  check("eligible: read once on open, with the stored gate (55 default) and the leagues in scope", eligibleCalls, [[55, ["NFL", "NBA"]]]);
  check("slot bar: Bears ML 2, the rest grey (3 legs on 1 parlay each)", $("[data-slot-bar]")?.getAttribute("aria-label"), "Bears ML · 2, 3 legs on 1 parlay each");

  // --- (2) what's going on: tap to highlight ---
  const lines = $$("[data-summary-line]");
  check("summary kinds", lines.map((l) => l.getAttribute("data-summary-line")), ["HEAVY", "HEDGED"]);
  const dimmed = () => $$("[data-ticket]").filter((t) => t.className.includes("opacity-35")).map((t) => t.getAttribute("data-ticket"));
  const litLegs = () => $$("[data-ticket-leg][data-lit]").map((l) => l.closest("[data-ticket]")!.getAttribute("data-ticket") + ":" + (l.querySelector("p")?.firstChild?.textContent ?? ""));
  check("nothing dimmed at first", dimmed(), []);
  await click(lines[0]);
  check("Heavy line: ticket #3 dims", dimmed(), ["3"]);
  check("Heavy line: the Bears ML legs light up", litLegs(), ["2:Bears ML", "1:Bears ML"]);
  check("Show all tickets appears", !!$("[data-show-all]"), true);
  await click($$("[data-summary-line]")[1]);
  check("Hedged line: all three tickets are in it", dimmed(), []);
  check("Hedged line: both sides light up", litLegs(), ["3:Packers +3.5", "2:Bears ML", "1:Bears ML"]);
  await click($$("[data-summary-line]")[1]);
  check("tap again clears", [dimmed(), litLegs(), !!$("[data-show-all]")], [[], [], false]);
  await click($$("[data-summary-line]")[0]);
  await click($("[data-show-all]"));
  check("Show all tickets clears", [dimmed(), litLegs()], [[], []]);

  // --- (3) tickets: status per leg, tags on open tickets ---
  check("open ticket order (newest first)", $$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), ["3", "2", "1"]);
  check("open legs say Pending / Not graded yet (no pick)", $$("[data-ticket='1'] [data-leg-status]").map((s) => s.textContent), ["Not graded yet", "Not graded yet"]);
  check("ticket #1's Bears ML is tagged ×2 and ↔ #3", ["×2", "↔ #3 Packers +3.5"].map((t) => ($("[data-ticket='1']")?.textContent ?? "").includes(t)), [true, true]);


  // --- Settled ---
  await click($("[data-view='SETTLED']"));
  check("Settled: ticket #4, Won", [$$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), $("[data-ticket='4']")?.textContent?.includes("Ticket #4Won")], [["4"], true]);
  check("Settled: its leg Won", $$("[data-ticket='4'] [data-leg-status]").map((s) => s.textContent), ["Won"]);
  await click($("[data-view='OPEN']"));

  // --- delete ---
  await click($("[data-delete-ticket='3']"));
  await settle();
  check("delete: the action is called with the ticket id", deleted, ["t3"]);
  check("delete: ticket #3 is gone, the hedge with it", [$$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), $$("[data-summary-line]").map((l) => l.getAttribute("data-summary-line"))], [["2", "1"], ["HEAVY"]]);
  check("delete: the button now says 2", text("[data-my-parlays-button]")?.startsWith("My Parlays (2)"), true);

  // --- 44px targets ---
  const small = $$("[data-my-parlays-panel] button").filter((b) => !/(min-h-\[4[04]px\]|h-11)/.test(b.className)).map((b) => b.textContent);
  check("every panel button has a 40-44px target", small, []);

  await act(() => root.unmount());
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
