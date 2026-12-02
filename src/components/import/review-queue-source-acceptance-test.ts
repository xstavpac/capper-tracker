// Bot API tokens PR 6, the UI half (review-queue.tsx, lib/review-card-labels.ts). Two halves:
//   1. The pure words, in a fixed time zone: the source line for Telegram, a named token, and a revoked / deleted
//      token ("API token"); the ambiguous-team candidate labels with a stored game (home, away, side unknown, a
//      near-miss capper suffix) and without one (label unchanged); nothing time-dependent before mount.
//   2. The real queue on jsdom (actions faked): the server render has no times (no hydration mismatch), the mounted
//      card shows "<capper> · <source> · <time>" under the pick text, team buttons carry the game, other question
//      types keep their labels, and the amber panel, Dismiss, the 44px buttons and answering still work.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/import/review-queue-source-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { ReviewCard, ReviewCardChoice } from "@/server/data/ingest-review-queue";
import { candidateLabel, reviewSourceLine, reviewSourceName } from "@/lib/review-card-labels";
import { teamShortName } from "@/lib/team-abbreviations";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

const NY = "America/New_York";
const QUEUED = "2026-11-26T07:14:00.000Z"; // 2:14 AM in New York
const KICKOFF = "2026-11-26T17:30:00.000Z"; // Thu 12:30 PM in New York
const tg = { capperName: "Godfather", source: { type: "TELEGRAM" as const }, createdAt: "2026-11-26T06:52:00.000Z" };
const namedTok = { capperName: "Five Star", source: { type: "API_TOKEN" as const, tokenName: "Telegram bot token" }, createdAt: QUEUED };
const ARMY_RECEIVED = "2026-12-02T19:12:43.000Z"; // 1:12 PM CT
const goneTok = { capperName: "Five Star", source: { type: "API_TOKEN" as const, tokenName: null }, createdAt: QUEUED };

// ---- 1 · The words ------------------------------------------------------------------------------
eq("source names", [reviewSourceName(tg.source), reviewSourceName(namedTok.source), reviewSourceName(goneTok.source)], ["Telegram", "Telegram bot token", "API token"]);
eq(
  "source line, mounted, New York",
  [reviewSourceLine(namedTok, true, NY), reviewSourceLine(tg, true, NY), reviewSourceLine(goneTok, true, NY)],
  ["Five Star · Telegram bot token · 2:14 AM", "Godfather · Telegram · 1:52 AM", "Five Star · API token · 2:14 AM"]
);
eq("source line before mount: no time", reviewSourceLine(namedTok, false), "Five Star · Telegram bot token");
const home = { home: "DET", away: "GB", side: "HOME" as const, startsAt: KICKOFF };
const away = { home: "BOS", away: "DET", side: "AWAY" as const, startsAt: KICKOFF };
const unknownSide = { home: "DET", away: "GB", side: null, startsAt: KICKOFF };
eq(
  "candidate labels with a stored game",
  [candidateLabel("Detroit Lions (NFL)", home, true, NY), candidateLabel("Detroit Pistons (NBA)", away, true, NY), candidateLabel("Detroit Lions (NFL)", unknownSide, true, NY)],
  ["Detroit Lions (NFL) · vs GB Thu 12:30 PM", "Detroit Pistons (NBA) · at BOS Thu 12:30 PM", "Detroit Lions (NFL) · GB @ DET Thu 12:30 PM"]
);
eq("candidate label keeps a near-miss capper suffix at the end", candidateLabel("Detroit Lions (NFL) - as Five Star", home, true, NY), "Detroit Lions (NFL) · vs GB Thu 12:30 PM - as Five Star");
eq("candidate label without a stored game: unchanged", [candidateLabel("Detroit Tigers (MLB)", undefined, true, NY), candidateLabel("Detroit Tigers (MLB)", undefined, false)], ["Detroit Tigers (MLB)", "Detroit Tigers (MLB)"]);
eq("candidate label before mount: no day or time", candidateLabel("Detroit Lions (NFL)", home, false), "Detroit Lions (NFL) · vs GB");
eq(
  "short names: listed pro teams, feed spelling variants, else the full name",
  ["Green Bay Packers", "St. Louis Blues", "St Louis Blues", "Montréal Canadiens", "LA Clippers", "New York Jets", "Winnipeg Jets", "Ohio State Buckeyes"].map(teamShortName),
  ["GB", "STL", "STL", "MTL", "LAC", "NYJ", "WPG", "Ohio State Buckeyes"]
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
    return { ok: true, pickLabel: "Detroit Lions ML" };
  },
  dismissReviewItemAction: async (id: string) => {
    calls.push("dismiss:" + id);
    return { ok: true };
  },
});

const choice = (c: Partial<ReviewCardChoice> & { id: string; label: string }): ReviewCardChoice => ({ playable: true, ...c });
const CARDS: ReviewCard[] = [
  {
    id: "c1",
    ...namedTok,
    lineText: "Detroit ML -110",
    day: "2026-11-26",
    questionType: "AMBIGUOUS_TEAM",
    choices: [
      choice({ id: "opt:0", label: "Detroit Lions (NFL)", game: home }),
      choice({ id: "opt:1", label: "Detroit Pistons (NBA)", game: away }),
      choice({ id: "opt:2", label: "Detroit Tigers (MLB)", playable: false, unmatched: "no MLB game today" }),
    ],
  },
  { id: "c2", ...tg, lineText: "Cubs under -110", day: "2026-11-26", questionType: "MISSING_TOTAL_LINE", choices: [choice({ id: "confirm", label: "Use the market line 8.5", inferredLine: 8.5, lineReason: "missing" })] },
  { id: "c3", ...goneTok, lineText: "Bills ML", day: "2026-11-26", questionType: "CAPPER_FUZZY", choices: [choice({ id: "use-suggestion", label: 'Use existing capper "Five Stars"', capperName: "Five Stars" })] },
  {
    id: "c4",
    capperName: "This Girl BETZ",
    source: { type: "TELEGRAM" },
    createdAt: ARMY_RECEIVED,
    lineText: "cbb Army ML",
    day: "2026-12-02",
    questionType: "FAR_FUTURE_GAME",
    league: "NCAAB",
    choices: [choice({ id: "game:401912233", label: "UMBC Retrievers @ Army Black Knights" }), choice({ id: "game:401912234", label: "Army Black Knights @ UAlbany Great Danes" })],
    gameInfo: {
      issue: "finished",
      notes: ["Looks like a result post"],
      receivedAt: ARMY_RECEIVED,
      candidates: [
        { id: "401912233", homeTeam: "Army Black Knights", awayTeam: "UMBC Retrievers", commenceTime: "2026-12-02T16:00:00Z", status: "final", teamSide: "HOME", best: true, homeShort: "Army", awayShort: "UMBC" },
        { id: "401912234", homeTeam: "UAlbany Great Danes", awayTeam: "Army Black Knights", commenceTime: "2026-12-06T00:00:00Z", status: "preview", teamSide: "AWAY", best: false, homeShort: "UAlbany", awayShort: "Army" },
      ],
    },
  },
];

async function main() {
  const React = await import("react");
  const g = globalThis as Record<string, unknown>;
  g.React = React;
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const router = { push: () => {}, replace: () => {}, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };
  const h = React.createElement;
  const { ReviewQueue } = await import("./review-queue");
  const tree = (cards: ReviewCard[]) => h(AppRouterContext.Provider, { value: router as never }, h(ReviewQueue, { initialCards: cards }));

  // The server render: no times anywhere, so the client's first render matches it.
  const { renderToString } = await import("react-dom/server");
  const ssr = renderToString(tree(CARDS)).replace(/<!-- -->/g, "");
  check("server render: no times (no hydration mismatch)", !/\d:\d\d [AP]M/.test(ssr));
  check("server render: team chips without day/time", ssr.includes(">Detroit Lions (NFL) · vs GB<"));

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
  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root = createRoot(el);
  await act(() => root.render(tree(CARDS)));
  await settle();

  // ---- the compact inbox rows (2026-12-02) ----
  const items = () => Array.from(el.querySelectorAll("li"));
  const leftOf = (li: Element) => li.children[0] as HTMLElement;
  const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  eq(
    "left column: the pick, then '<capper> · <received time>', then the amber issue line",
    items().slice(0, 3).map((li) => Array.from(leftOf(li).children).map((c) => c.textContent)),
    [
      ["Detroit ML -110", "Five Star · " + timeOf(QUEUED), "Which team?"],
      ["Cubs under -110", "Godfather · " + timeOf(tg.createdAt), "No total line in the pick"],
      ["Bills ML", "Five Star · " + timeOf(QUEUED), 'New capper name - same as "Five Stars"?'],
    ]
  );
  const chipsOf = (li: Element) => Array.from(li.querySelectorAll("button")).filter((b) => b.getAttribute("aria-label") !== "Dismiss pick");
  eq(
    "team row: each candidate chip labelled from its stored game; no-game chip keeps its label",
    chipsOf(items()[0]).map((b) => b.textContent),
    [candidateLabel("Detroit Lions (NFL)", home, true), candidateLabel("Detroit Pistons (NBA)", away, true), "Detroit Tigers (MLB)"]
  );
  eq("other question types: their answers as chips", [chipsOf(items()[1]).map((b) => b.textContent), chipsOf(items()[2]).map((b) => b.textContent)], [["Use the market line 8.5"], ['Use existing capper "Five Stars"']]);
  check("no-game candidate stays disabled with its reason", (chipsOf(items()[0])[2] as HTMLButtonElement).disabled && items()[0].textContent!.includes("Some answers are unavailable: no MLB game today"));
  check("every row has a 44px icon-only dismiss labelled 'Dismiss pick'", items().every((li) => {
    const x = li.querySelector('button[aria-label="Dismiss pick"]');
    return !!x && x.className.includes("h-11") && x.className.includes("w-11") && (x.textContent ?? "").trim() === "";
  }));
  check("every button is a 44px touch target", Array.from(el.querySelectorAll("button")).every((b) => b.className.includes("min-h-[44px]") || b.className.includes("h-11")));
  const section = el.querySelector("section")!;
  check("white panel, 1px light border, 20px radius, no wash/glow; dark = card", ["rounded-[20px]", "border", "bg-white", "dark:bg-card", "dark:border-border"].every((c) => section.className.includes(c)) && !/amber|shadow/.test(section.className));
  eq("header: 'Needs review' + count line + sources", [el.querySelector("h2")?.textContent, el.querySelector("header")?.textContent?.includes("4 picks waiting for an answer"), el.querySelector("header")?.textContent?.includes("Telegram · bots · screenshots")], ["Needs review", true, true]);
  check("rows are separated by thin dividers", (el.querySelector("ul") as HTMLElement).className.includes("divide-y"));

  // (f) The Army row: today's FINAL game first, marked Best match; then the later game; then "Other game…".
  const army = items()[3];
  const armyChips = chipsOf(army).map((b) => b.textContent);
  eq("Army row: league chip NCAAB beside the pick", army.querySelector("span + span")?.textContent, "NCAAB");
  check("Army row: first chip is the UMBC game, Best match, Final", /^Best match.*vs UMBCFinal$/.test(armyChips[0] ?? ""), JSON.stringify(armyChips));
  check("Army row: the best chip has the 2px blue border + light blue fill", chipsOf(army)[0].className.includes("border-2") && chipsOf(army)[0].className.includes("border-blue-500") && chipsOf(army)[0].className.includes("bg-blue-50"));
  check("Army row: second chip is the UAlbany game, plain", /@ UAlbany/.test(armyChips[1] ?? "") && !chipsOf(army)[1].className.includes("border-blue-500"));
  eq("Army row: last chip is the dashed 'Other game…'", [armyChips[armyChips.length - 1], chipsOf(army)[armyChips.length - 1].className.includes("border-dashed")], ["Other game…", true]);
  check("Army row: issue line says the game already finished", /^Game already finished/.test(leftOf(army).children[2]?.textContent ?? ""));
  eq("Army row: result-post note under the issue", leftOf(army).children[3]?.textContent, "Looks like a result post");

  // Answering: one click on a chip logs it (no confirm step) and removes the row; X dismisses.
  const click = async (b: Element | undefined) => {
    if (!b) throw new Error("no such button");
    await act(() => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
    await settle();
  };
  await click(chipsOf(army)[0]);
  eq("Army: one click on the best chip resolves its stored game choice", calls, ["resolve:c4:game:401912233"]);
  check("...row gone, confirmation shown, count down", items().length === 3 && el.textContent!.includes("Logged Detroit Lions ML for This Girl BETZ.") && el.querySelector("header")!.textContent!.includes("3 picks waiting"));
  await click(chipsOf(items()[0])[0]);
  eq("team chip resolves its stored choice", calls[1], "resolve:c1:opt:0");
  await click(items()[0].querySelector('button[aria-label="Dismiss pick"]')!);
  eq("X dismisses", calls[2], "dismiss:c2");
  check("count follows", el.querySelector("header")!.textContent!.includes("1 pick waiting for an answer"));
  await act(() => root.unmount());

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
