// "Needs review" asks once per new capper (2026-12-26, lib/review-new-capper-groups.ts). Two halves:
//   1. The grouping, pure: two or more rows that only ask to create the same capper become one entry where the first
//      row was; a single such row, a near-miss name ("same as X?"), a player question for a new capper, and a row with
//      no playable choice keep their own rows; names that the capper insert treats as one capper group together.
//   2. The real queue on jsdom (actions faked): one "Create capper" chip for Tony George's two picks, both listed
//      with their own X; one click sends both item ids in one request and removes both picks; Sauce's player
//      question is untouched; X on a grouped pick dismisses just that pick and the last one goes back to a plain row.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/import/review-queue-new-capper-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { ReviewCard, ReviewCardChoice } from "@/server/data/ingest-review-queue";
import { groupNewCapperCards, newCapperKey, newCapperOnlyName } from "@/lib/review-new-capper-groups";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const choice = (c: Partial<ReviewCardChoice> & { id: string; label: string }): ReviewCardChoice => ({ playable: true, ...c });
const base = { day: "2026-12-26", source: { type: "TELEGRAM" as const }, createdAt: "2026-12-26T16:59:00.000Z", league: "NFL" };
const newCapper = (id: string, name: string, lineText: string, extra: Partial<ReviewCard> = {}): ReviewCard => ({
  id,
  ...base,
  capperName: name,
  lineText,
  questionType: "CAPPER_FUZZY",
  choices: [choice({ id: "new-capper", label: `Create capper "${name}"`, capperName: name })],
  ...extra,
});

const tony1 = newCapper("t1", "Tony George", "T.J. Hockenson over 4.5 receptions 6u");
const tony2 = newCapper("t2", "Tony George", "T.J. Hockenson anytime TD 2u");
const sauce: ReviewCard = {
  id: "s1",
  ...base,
  capperName: "Sauce",
  lineText: "Mason over 44.5 rushing yards",
  createdAt: "2026-12-26T17:10:00.000Z",
  questionType: "PLAYER_AMBIGUITY",
  choices: [
    choice({ id: "opt:0", label: "Jordan Mason — Vikings RB", playerName: "Jordan Mason" }),
    choice({ id: "opt:1", label: "Lance Mason — Patriots TE", playerName: "Lance Mason" }),
  ],
};

// ---- 1 · The grouping ---------------------------------------------------------------------------
eq("new-capper-only row: its name", newCapperOnlyName(tony1), "Tony George");
eq(
  "other rows ask something else",
  [
    newCapperOnlyName(sauce),
    newCapperOnlyName(newCapper("f", "Gama Capper", "Bills ML", { choices: [choice({ id: "use-suggestion", label: "x", capperName: "Gamma Capper" }), choice({ id: "new-capper", label: "y", capperName: "Gama Capper" })] })),
    newCapperOnlyName(newCapper("u", "Tony George", "Bills ML", { choices: [choice({ id: "new-capper", label: "x", capperName: "Tony George", playable: false, unmatched: "no game" })] })),
    newCapperOnlyName({ ...sauce, choices: [choice({ id: "opt:0|", label: 'Jordan Mason - as new capper "Tony George"', capperName: "Tony George" })] }),
  ],
  [null, null, null, null]
);
eq("names the insert treats as one capper share a key", [newCapperKey("Tony George"), newCapperKey(" tony-george "), newCapperKey("TonyGeorge")], ["tonygeorge", "tonygeorge", "tonygeorge"]);

const entries = groupNewCapperCards([tony1, sauce, tony2]);
eq(
  "Tony's two rows become one entry where the first was; Sauce keeps his row",
  entries.map((e) => (e.kind === "card" ? "card:" + e.card.id : "group:" + e.capperName + ":" + e.cards.map((c) => c.id).join(","))),
  ["group:Tony George:t1,t2", "card:s1"]
);
eq("a single new-capper row stays a plain row", groupNewCapperCards([tony1, sauce]).map((e) => e.kind), ["card", "card"]);
eq(
  "different new cappers: one group each",
  groupNewCapperCards([tony1, newCapper("a1", "Ace", "Bills ML"), tony2, newCapper("a2", "Ace", "Jets ML")]).map((e) => (e.kind === "newCapper" ? e.capperName + ":" + e.cards.length : "card")),
  ["Tony George:2", "Ace:2"]
);

// ---- 2 · The queue ------------------------------------------------------------------------------
const calls: string[] = [];
function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}
stub("../../server/actions/ingest-review", {
  resolveReviewItemAction: async (id: string, choiceId: string) => {
    calls.push("resolve:" + id + ":" + choiceId);
    return { ok: true };
  },
  resolveNewCapperReviewItemsAction: async (ids: string[]) => {
    calls.push("create:" + ids.join(","));
    return {
      ok: true,
      capperName: "Tony George",
      logged: ids.map((id) => ({ itemId: id, pickLabel: id === "t1" ? "Hockenson o4.5 rec" : "Hockenson ATD" })),
      failed: [],
    };
  },
  dismissReviewItemAction: async (id: string) => {
    calls.push("dismiss:" + id);
    return { ok: true };
  },
});

async function main() {
  const React = await import("react");
  const g = globalThis as Record<string, unknown>;
  g.React = React;
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };
  const h = React.createElement;
  const { ReviewQueue } = await import("./review-queue");
  const tree = (cards: ReviewCard[]) => h(AppRouterContext.Provider, { value: router as never }, h(ReviewQueue, { initialCards: cards }));

  const { renderToString } = await import("react-dom/server");
  const ssr = renderToString(tree([tony1, tony2, sauce])).replace(/<!-- -->/g, "");
  check("server render: no times (no hydration mismatch)", !/\d:\d\d [AP]M/.test(ssr));

  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/picks/import" });
  const win = dom.window;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const settle = async () => {
    for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };
  const click = async (b: Element | null | undefined) => {
    if (!b) throw new Error("no such button");
    await act(() => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
    await settle();
  };
  const mount = async (cards: ReviewCard[]) => {
    const el = win.document.createElement("div");
    win.document.body.appendChild(el);
    const root = createRoot(el);
    await act(() => root.render(tree(cards)));
    await settle();
    return el;
  };
  const rows = (el: Element) => Array.from(el.querySelectorAll("ul > li"));
  const createChips = (el: Element) => Array.from(el.querySelectorAll("button")).filter((b) => (b.textContent ?? "").startsWith("Create capper"));

  // (a) The screenshot's queue: Tony George's two picks under one prompt, Sauce's player question as before.
  const el = await mount([tony1, tony2, sauce]);
  eq("two rows: Tony George's group, then Sauce", rows(el).length, 2);
  eq("one Create capper chip in the whole panel", createChips(el).map((b) => b.textContent), ['Create capper "Tony George"']);
  const group = rows(el)[0];
  check("group names the capper, the count and the question", group.textContent!.includes("Tony George") && group.textContent!.includes("2 picks waiting") && group.textContent!.includes("New capper name"));
  eq("group lists both picks", Array.from(group.querySelectorAll('[role="listitem"]')).map((p) => p.querySelector("span")?.textContent), [tony1.lineText, tony2.lineText]);
  eq("each grouped pick has its own 44px X", Array.from(group.querySelectorAll('[role="listitem"] button[aria-label="Dismiss pick"]')).map((b) => b.className.includes("h-11") && b.className.includes("w-11")), [true, true]);
  check("Sauce still asks which player", rows(el)[1].textContent!.includes("which one?") && rows(el)[1].textContent!.includes("Jordan Mason — Vikings RB"));
  check("header still counts picks", el.querySelector("header")!.textContent!.includes("3 picks waiting"));
  check("every button is a 44px touch target", Array.from(el.querySelectorAll("button")).every((b) => b.className.includes("min-h-[44px]") || b.className.includes("h-11")));

  await click(createChips(el)[0]);
  eq("one click: one request with both item ids", calls, ["create:t1,t2"]);
  check("...both picks gone, Sauce left", rows(el).length === 1 && rows(el)[0].textContent!.includes("Mason over 44.5"));
  check("...one confirmation naming the capper and both picks", el.textContent!.includes("Created Tony George and logged 2 picks: Hockenson o4.5 rec; Hockenson ATD."));
  check("...count down to 1", el.querySelector("header")!.textContent!.includes("1 pick waiting"));

  // (b) X on a grouped pick dismisses just that one; the other goes back to a plain row with its own chip.
  calls.length = 0;
  const el2 = await mount([tony1, tony2]);
  await click(rows(el2)[0].querySelectorAll('[role="listitem"] button[aria-label="Dismiss pick"]')[1]);
  eq("X dismisses only that pick", calls, ["dismiss:t2"]);
  check("the last Tony pick is a plain row with its own Create capper chip", rows(el2).length === 1 && rows(el2)[0].textContent!.includes(tony1.lineText) && createChips(el2).length === 1);
  await click(createChips(el2)[0]);
  eq("its chip answers that one row as before", calls[1], "resolve:t1:new-capper");

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
