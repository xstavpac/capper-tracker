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
let clearCalls = 0;
const eligibleCalls: unknown[][] = [];
const eligiblePick = (n: number) => ({
  pickId: "e" + n, capperId: "c" + n, capperName: "Capper " + n, capperColorTag: null, capperIsFavorite: false, category: "SPREAD", leagueName: "NBA", gameId: "nba9", gameLabel: "Heat @ Magic",
  betDetail: "Heat +" + n + ".5", odds: -110, units: 1, status: "PENDING", betType: "SPREAD", period: "FULL_GAME", rawBetDetail: "Heat +" + n + ".5", propMarket: null, line: n + 0.5,
  homeTeam: "Orlando Magic", awayTeam: "Miami Heat", gameTime: "2099-01-01T23:00:00.000Z", teamGroup: "AWAY", teamLabel: "", teamColor: null, datePosted: "2098-12-31T00:00:00.000Z",
});
// 8 eligible picks: the list shows 6, then Show all 8.
const ELIGIBLE = {
  minWinPct: 55,
  count: 8,
  items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ pickId: "e" + n, label: "Heat +" + n + ".5", gameLabel: "Heat @ Magic", gameTime: "2099-01-01T23:00:00.000Z", leagueName: "NBA", capperName: "Capper " + n, recordLine: "63% (19–11) · Spread · NBA 8–4", combinedWinPct: 60, pick: eligiblePick(n) })),
};
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/parlay-slip", { getSlipPickStatesAction: async () => ({}) });
stub("../../server/actions/my-parlays", {
  getMyParlaysAction: async () =>
    clearCalls > 0 ? { ...INITIAL, tickets: [], maxNumber: 0 } : { ...INITIAL, tickets: INITIAL.tickets.filter((t) => !deleted.includes(t.id)) },
  clearMyParlaysAction: async () => {
    clearCalls++;
    return { ok: true, deleted: 3 };
  },
  deleteSentParlayAction: async (tid: string) => {
    deleted.push(tid);
    return { ok: true };
  },
  saveSentParlayAction: async () => ({ ok: false, error: "not used" }),
  getEligibleUnusedAction: async (...args: unknown[]) => {
    eligibleCalls.push(args);
    return ELIGIBLE;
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
  const { ExposureTags } = await import("./exposure-tags");
  const { boardBet } = await import("@/lib/parlay/exposure");
  const h = React.createElement;
  // scrollIntoView: jsdom has none; record what the hedge chip scrolls to.
  const scrolled: string[] = [];
  win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute("data-hedge-entry") ?? "ticket:" + this.getAttribute("data-ticket"));
  };
  // Two generator leg tiles outside the panel: Bears ML (its game has a Hedges entry: Packers +3.5 on #3) and an NBA
  // Under 220.5 not yet sent (against #2's Over 220.5; the NBA game has no entry - no pair among the parlays).
  const board = (g: typeof NFL, betType: string, detail: string, line: number | null) =>
    boardBet({ gameId: g.eventId, leagueName: g.leagueName, homeTeam: g.homeTeam, awayTeam: g.awayTeam, gameTime: g.gameTime, betType, period: "FULL_GAME", rawBetDetail: detail, line });
  const tiles = h(
    "div",
    null,
    h("div", { "data-tile": "bears" }, h(ExposureTags, { bet: board(NFL, "MONEYLINE", "Bears ML", null) })),
    h("div", { "data-tile": "under" }, h(ExposureTags, { bet: board(NBA, "TOTAL", "Under 220.5", 220.5) }))
  );
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };

  const { useMyParlays } = await import("./my-parlays-context");
  let pool!: ReturnType<typeof useParlayPool>;
  let mine!: ReturnType<typeof useMyParlays>;
  function Probe() {
    pool = useParlayPool();
    mine = useMyParlays();
    return null;
  }
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root = createRoot(el);
  await act(() =>
    root.render(h(ParlayPoolProvider, { userId: "u1", children: null }, h(MyParlaysProvider, { initial: INITIAL, children: null }, h(Probe), h(MyParlaysButton), tiles, h(MyParlaysPanel, { leagues: ["NFL", "NBA"] }))))
  );
  await settle();

  const $ = (sel: string) => win.document.querySelector(sel) as HTMLElement | null;
  const $$ = (sel: string) => Array.from(win.document.querySelectorAll(sel)) as HTMLElement[];
  const text = (sel: string) => $(sel)?.textContent ?? null;
  const click = (e: HTMLElement | null) => act(() => void e!.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));

  // --- the button ---
  check("button: 3 open parlays (#4 is settled: its game is long over)", text("[data-my-parlays-button]")?.startsWith("My Parlays (3)"), true);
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
  check("big picture: title case header and subline", [text("[data-big-picture] h3"), $("[data-big-picture]")?.textContent?.includes("How your open parlays overlap")], ["The Big Picture", true]);
  check("big picture: the generator's soft blue panel (parlay-glass, light blue border), no dark background", [$("[data-big-picture]")?.className.includes("parlay-glass"), /bg-\[#0|bg-black|text-white\b/.test($("[data-big-picture]")?.outerHTML ?? "")], [true, false]);
  check("tiles: five, in one auto-fit row on wide screens (190px min), 2 per row on phones", [$$("[data-hero-tile]").length, $("[data-hero-tiles]")?.className.includes("minmax(190px,1fr)"), $("[data-hero-tiles]")?.className.includes("grid-cols-2")], [5, true, true]);
  check("tile: open parlays", tile("open"), "Open parlays3sent to FanDuel");
  check("tile: unique legs 4 of 5, no Heavy overlap (0.8)", tile("unique"), "Unique legs4 of 5distinct bets");
  check("tile: most riding on", tile("risk"), "Most riding onBears ML2 of 3 parlays would lose");
  check("tile: hedges 1 pair", tile("hedges"), "Hedges1 pairopposite sides covered");
  check("tile: most riding on wraps to 2 lines at most, full name in the tooltip", [$("[data-hero-tile='risk'] [data-tile-value]")?.className.includes("line-clamp-2"), $("[data-hero-tile='risk'] [data-tile-value]")?.getAttribute("title")], [true, "Bears ML"]);
  check("tile: eligible picks unused (from the server)", tile("unused"), "Eligible picks unused8tap to view");
  check("eligible: read once on open, with the stored gate (55 default) and the leagues in scope", eligibleCalls, [[55, ["NFL", "NBA"]]]);
  check("slot bar: Bears ML 2, the rest grey (3 legs on 1 parlay each)", $("[data-slot-bar]")?.getAttribute("aria-label"), "Bears ML · 2, 3 legs on 1 parlay each");

  // --- Eligible picks unused: tap to view, Add to slip ---
  check("eligible list closed at first", $("[data-eligible-list]"), null);
  await click($("[data-hero-tile='unused']"));
  check("eligible list: header", $("[data-eligible-list]")?.textContent?.includes("Pending today · pass your 55% win rate · on none of your parlays"), true);
  check("eligible list: 6 rows, then Show all 8", [$$("[data-eligible-pick]").length, text("[data-eligible-show-all]")], [6, "Show all 8"]);
  check("eligible row: pick, game, capper · record line", $("[data-eligible-pick='e1']")?.textContent, "Heat +1.5Heat @ MagicCapper 1 · 63% (19–11) · Spread · NBA 8–4Add to slip");
  const slipBefore = pool.pool.length;
  await click($("[data-add-to-slip='e1']"));
  check("Add to slip: the pick is in the Parlay slip", [pool.isInPool("e1"), pool.pool.length - slipBefore], [true, 1]);
  check("Add to slip: the button now says In slip (disabled)", [text("[data-add-to-slip='e1']"), $("[data-add-to-slip='e1']")?.hasAttribute("disabled")], ["In slip", true]);
  await click($("[data-eligible-show-all]"));
  check("Show all: every row", $$("[data-eligible-pick]").length, 8);
  await click($("[data-hero-tile='unused']"));
  check("tap the tile again: the list closes", $("[data-eligible-list]"), null);
  check("slot card: label and caption", [$("[data-slot-card]")?.textContent?.includes("Where your 5 leg slots go"), $("[data-slot-card]")?.textContent?.includes("wider = on more parlays")], [true, true]);
  check("section headers in title case", $$("[data-my-parlays-panel] h3").map((h) => h.textContent), ["The Big Picture", "What's Going On", "Hedges", "Your Parlays"]);
  check("Open | Settled: the active side is the generator's primary blue pill", $("[data-view='OPEN']")?.className.includes("pill-active"), true);

  // --- (2) what's going on: tap to highlight ---
  const lines = $$("[data-summary-line]");
  check("summary kinds (hedges have their own section)", lines.map((l) => l.getAttribute("data-summary-line")), ["HEAVY"]);
  const dimmed = () => $$("[data-ticket]").filter((t) => t.className.includes("opacity-35")).map((t) => t.getAttribute("data-ticket"));
  const litLegs = () => $$("[data-ticket-leg][data-lit]").map((l) => l.closest("[data-ticket]")!.getAttribute("data-ticket") + ":" + (l.querySelector("p")?.firstChild?.textContent ?? ""));
  check("nothing dimmed at first", dimmed(), []);
  await click(lines[0]);
  check("Heavy line: parlay #3 dims", dimmed(), ["3"]);
  check("Heavy line: the Bears ML legs light up", litLegs(), ["2:Bears ML", "1:Bears ML"]);
  check("Show all parlays appears", text("[data-show-all]"), "Show all parlays");
  // --- Hedges: one entry per game, grouped by opposing line ---
  check("Hedges: one entry, the NFL game", $$("[data-hedge-entry]").map((e) => e.getAttribute("data-hedge-entry")), ["nfl1"]);
  check("Hedges entry text", text("[data-hedge-entry]"), "Green Bay Packers @ Chicago BearsBears ML (#1 #2)Packers +3.5 · #3 · middle if Chicago Bears wins by 1–3");
  await click($("[data-hedge-entry]"));
  check("Hedges entry: all three parlays are in it", dimmed(), []);
  check("Hedges entry: both sides light up", litLegs(), ["3:Packers +3.5", "2:Bears ML", "1:Bears ML"]);
  await click($("[data-hedge-entry]"));
  check("tap again clears", [dimmed(), litLegs(), !!$("[data-show-all]")], [[], [], false]);
  await click($$("[data-summary-line]")[0]);
  await click($("[data-show-all]"));
  check("Show all parlays clears", [dimmed(), litLegs()], [[], []]);

  // --- (3) tickets: status per leg, tags on open tickets ---
  check("open parlay order (newest first)", $$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), ["3", "2", "1"]);
  check("open legs say Pending / Not graded yet (no pick)", $$("[data-ticket='1'] [data-leg-status]").map((s) => s.textContent), ["Not graded yet", "Not graded yet"]);
  // N = the OTHER open parlays (2): the Bears side is on #2 only; #3's Packers +3.5 is a middle, a partial hedge.
  // #1's second leg, Lakers ML: #2's Over 220.5 on that game is a total against a side - partial coverage too.
  check("parlay #1's Bears ML: Bears 1/2 and Partial coverage 1/2; its Lakers ML: Partial coverage 1/2; no old chips", [$$("[data-ticket='1'] [data-exposure-tag]").map((c) => c.textContent), $$("[data-ticket='1'] [data-exposure-tags]").some((t) => /×|Hedged on|Stacked/.test(t.textContent ?? ""))], [["Bears 1/2", "Partial coverage 1/2", "Partial coverage 1/2"], false]);

  // --- the hedge chip on a leg tile: opens the panel on that game's Hedges entry ---
  await click($("[aria-label='Close']"));
  check("panel closed", $("[data-my-parlays-panel]"), null);
  check("generator tile: Bears 2/3 and Partial coverage 1/3 (never Hedged), no line on the tile", [$$("[data-tile='bears'] [data-exposure-tag]").map((c) => c.textContent), text("[data-tile='bears']")?.includes("Packers")], [["Bears 2/3", "Partial coverage 1/3"], false]);
  await click($("[data-tile='bears'] [data-exposure-tag='PARTIAL']"));
  await settle();
  check("chip: the panel opens on Open", [!!$("[data-my-parlays-panel]"), $("[data-view='OPEN']")?.getAttribute("aria-pressed")], [true, "true"]);
  check("chip: that game's entry is highlighted and scrolled to", [$$("[data-hedge-entry][data-lit]").map((e) => e.getAttribute("data-hedge-entry")), scrolled], [["nfl1"], ["nfl1"]]);
  check("chip: its parlays light up", litLegs(), ["3:Packers +3.5", "2:Bears ML", "1:Bears ML"]);
  await click($("[aria-label='Close']"));
  await click($("[data-my-parlays-button]"));
  check("closing clears the chip's highlight", $$("[data-hedge-entry][data-lit]").length, 0);
  // A chip inside the panel (on parlay #1's leg) lands on the entry too.
  await click($("[data-ticket='1'] [data-exposure-tag='PARTIAL']"));
  await settle();
  check("a parlay's own chip: highlights the entry", $$("[data-hedge-entry][data-lit]").map((e) => e.getAttribute("data-hedge-entry")), ["nfl1"]);
  await click($("[data-show-all]"));
  // A leg not yet sent: its game has no entry, so the parlays holding the other side light up.
  await click($("[aria-label='Close']"));
  check("Under 220.5 tile: Hedged 1/3 (#2's Over 220.5, the exact opposite); Partial coverage 1/3 (#1's Lakers ML, a side against this total); no Under on any parlay, so no side badge; New", $$("[data-tile='under'] [data-exposure-tag]").map((c) => c.textContent), ["Hedged 1/3", "Partial coverage 1/3", "New"]);
  scrolled.length = 0;
  await click($("[data-tile='under'] [data-exposure-tag='HEDGED']"));
  await settle();
  check("no entry for its game: parlay #2 lit, scrolled to, the others dimmed", [dimmed(), scrolled, $$("[data-hedge-entry][data-lit]").length], [["3", "1"], ["ticket:2"], 0]);
  await click($("[data-show-all]"));
  check("Show all parlays clears it", dimmed(), []);
  // The side-vs-total Partial badge: no Hedges entry for that pair, so the parlay it counts (#1's Lakers ML) lights.
  await click($("[aria-label='Close']"));
  scrolled.length = 0;
  await click($("[data-tile='under'] [data-exposure-tag='PARTIAL']"));
  await settle();
  check("side-vs-total Partial: parlay #1 lit, scrolled to, the others dimmed", [dimmed(), scrolled, $$("[data-hedge-entry][data-lit]").length], [["3", "2"], ["ticket:1"], 0]);
  await click($("[data-show-all]"));


  // --- Settled ---
  await click($("[data-view='SETTLED']"));
  check("Settled: parlay #4, Won", [$$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), $("[data-ticket='4']")?.textContent?.includes("Parlay #4Won")], [["4"], true]);
  check("Settled: the active side is now Settled", [$("[data-view='SETTLED']")?.className.includes("pill-active"), $("[data-view='OPEN']")?.className.includes("pill-active")], [true, false]);
  check("Settled: its leg Won", $$("[data-ticket='4'] [data-leg-status]").map((s) => s.textContent), ["Won"]);
  await click($("[data-view='OPEN']"));

  // --- delete ---
  await click($("[data-delete-ticket='3']"));
  await settle();
  check("delete: the action is called with the parlay id", deleted, ["t3"]);
  check("delete: parlay #3 is gone, the hedge with it", [$$("[data-ticket]").map((t) => t.getAttribute("data-ticket")), $$("[data-summary-line]").map((l) => l.getAttribute("data-summary-line")), $("[data-hedges]")], [["2", "1"], ["HEAVY"], null]);
  check("delete: the button now says 2", text("[data-my-parlays-button]")?.startsWith("My Parlays (2)"), true);

  // --- 44px targets ---
  const small = $$("[data-my-parlays-panel] button").filter((b) => !/(min-h-\[4[04]px\]|h-11)/.test(b.className) && !b.hasAttribute("data-exposure-tag")).map((b) => b.textContent);
  check("every panel button has a 40-44px target", small, []);
  // The hedge chip is small to the eye; its invisible hit area reaches 44px.
  const hedgeBadges = $$("button[data-exposure-tag]");
  check("hedge badges: an invisible 44px hit area (26px + 2 × 9px)", [hedgeBadges.length > 0, hedgeBadges.every((b) => b.className.includes("before:-inset-y-[9px]"))], [true, true]);
  check("no 'ticket' or 'die' in the panel's words", /\btickets?\b|\bdie/i.test($("[data-my-parlays-panel]")?.textContent ?? ""), false);

  // --- Start fresh ---
  check("Start fresh: in the header, Open view", [text("[data-start-fresh]"), !!$("[data-my-parlays-panel] > div:first-child [data-start-fresh]")], ["Start fresh", true]);
  await click($("[data-view='SETTLED']"));
  check("Start fresh: not in the Settled view", $("[data-start-fresh]"), null);
  await click($("[data-view='OPEN']"));
  check("Start fresh: no confirm until tapped", $("[data-clear-confirm]"), null);
  await click($("[data-start-fresh]"));
  check("confirm: title counts every parlay, open and settled (#4, #2, #1)", text("#clear-confirm-title"), "Clear all 3 parlays?");
  check(
    "confirm: the warning",
    text("#clear-confirm-text"),
    "This removes every open and settled parlay from My Parlays and can't be undone. Your picks, slip and FanDuel bets aren't touched."
  );
  check("confirm: Cancel / Clear all (red)", [text("[data-clear-cancel]"), text("[data-clear-all]"), $("[data-clear-all]")?.className.includes("bg-red-600")], ["Cancel", "Clear all", true]);
  check("confirm: every button has a 44px target", $$("[data-clear-confirm] button").every((b) => b.className.includes("min-h-[44px]")), true);
  await click($("[data-clear-cancel]"));
  check("Cancel: closes, nothing cleared", [$("[data-clear-confirm]"), clearCalls, $$("[data-ticket]").length], [null, 0, 2]);
  await click($("[data-start-fresh]"));
  await act(() => void win.document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })));
  check("Escape: closes the confirm first, the panel stays open", [$("[data-clear-confirm]"), !!$("[data-my-parlays-panel]"), clearCalls], [null, true, 0]);
  await click($("[data-start-fresh]"));
  await click($("[data-clear-all]"));
  await settle();
  check("Clear all: the action is called once", clearCalls, 1);
  check("Clear all: no parlays left, the confirm closed", [$$("[data-ticket]").length, $("[data-clear-confirm]"), $$("[data-summary-line]").length], [0, null, 0]);
  check("Clear all: the empty state", text("[data-empty]"), "No parlays yet — parlays you send to FanDuel show up here.");
  check("Clear all: the next parlay is #1 again", mine.nextNumber, 1);
  check("Clear all: Start fresh is gone (nothing to clear)", $("[data-start-fresh]"), null);
  check("Clear all: the button says 0", text("[data-my-parlays-button]")?.startsWith("My Parlays (0)"), true);
  await click($("[data-view='SETTLED']"));
  check("Clear all: Settled shows the same empty state", $("[data-my-parlays-panel]")?.textContent?.includes("No parlays yet — parlays you send to FanDuel show up here."), true);
  await click($("[data-view='OPEN']"));

  // --- a tie: Most riding on names how many, never one of them ---
  {
    const { BigPicture } = await import("./my-parlays-panel");
    const { computeExposure } = await import("@/lib/parlay/exposure");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const six = ["Minnesota +8.5", "Atlanta -2.5", "Boston -4.5", "Celtics +3.5", "Denver -1.5", "Lakers +6.5"];
    const legsOf = () => six.map((d, i) => leg({ ...NBA, eventId: "g" + i, gameTime: `2099-01-01T1${i}:00:00.000Z` }, "SPREAD", d, Number(d.split(" ")[1])));
    const e = computeExposure([ticket(1, legsOf()), ticket(2, legsOf()), ticket(3, [leg(NFL, "MONEYLINE", "Bears ML")])]);
    const html = renderToStaticMarkup(h(BigPicture, { exposure: e, eligible: null }));
    const tieDom = new JSDOM(html).window.document;
    check("tie tile: '6 legs tied' / 'each on 2 of 3 parlays'", tieDom.querySelector("[data-hero-tile='risk']")?.textContent, "Most riding on6 legs tiedeach on 2 of 3 parlays");
    check("tie tile: the tooltip lists every tied leg", tieDom.querySelector("[data-hero-tile='risk'] [data-tile-value]")?.getAttribute("title"), "Minnesota +8.5, Atlanta -2.5, Boston -4.5, Celtics +3.5, Denver -1.5 and Lakers +6.5");
    check("tie: every tied leg is in the legend", six.every((d) => (tieDom.querySelector("[data-slot-legend]")?.textContent ?? "").includes(d + " · 2")), true);
    check("tie: the summary line lists the tied legs", e.summaryLines[0].text, "Minnesota +8.5, Atlanta -2.5, Boston -4.5, Celtics +3.5, Denver -1.5 and Lakers +6.5 are each on 2 of 3 parlays — if any one misses, 2 of 3 parlays would lose.");
  }

  await act(() => root.unmount());
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
