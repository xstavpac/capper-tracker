// The Screenshot tab on jsdom: the real Catalog Import form and drop zone, with every server action faked (the AI read
// included). Tabs, drop / paste / file picker, the five-image and daily limits, one upload at a time, error states,
// the read text in an editable box, preview, import, and unanswered questions going to Needs review - nothing is
// saved before the Import button. Pure - no DB, no network. Run:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/import/screenshot-drop-acceptance-test.ts
import { JSDOM } from "jsdom";
import type { ScreenshotReadResult } from "@/lib/screenshot-import";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : "  " + detail}`);
  if (!pass) failures++;
}
const eq = (label: string, actual: unknown, expected: unknown) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);

function stub(relativePath: string, exports: Record<string, unknown>) {
  const path = require.resolve(relativePath);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as unknown as NodeJS.Module;
}

// ---- the fakes ----
let replies: (ScreenshotReadResult | "throw" | "hold")[] = [];
const reads: string[] = [];
let release: ((r: ScreenshotReadResult) => void) | null = null;
const imports: { raw?: string; capperName: string }[][] = [];
const parlayImports: { capperName: string; units: number; linesAsWritten?: boolean; legs: { description: string; odds: number; hasExplicitOdds: boolean }[] }[][] = [];
const mlpImports: { capperName: string; units: number; lineText: string; statedOdds: number | null; legs: { raw?: string }[] }[][] = [];
const parks: { questions: { type: string; pick: { raw: string } }[]; text: string; requestId: string }[] = [];
let parkFails = false;
stub("../../server/actions/screenshot-import", {
  readScreenshotAction: async (form: FormData) => {
    reads.push((form.get("image") as File).name);
    const next = replies.shift();
    if (next === "throw") throw new TypeError("Failed to fetch");
    if (next === "hold") return new Promise<ScreenshotReadResult>((resolve) => (release = resolve));
    if (!next) throw new Error("unexpected read");
    return next;
  },
  parkScreenshotQuestionsAction: async (input: (typeof parks)[number]) => {
    parks.push(input);
    return parkFails ? { ok: false, error: "failed" } : { ok: true, queued: input.questions.map((_, i) => i), notQueued: [] };
  },
});
stub("../../lib/shrink-screenshot", { shrinkForRead: async (f: Blob & { name?: string }) => (f.name?.startsWith("corrupt") ? null : f) });
stub("../../server/actions/bulk-picks", {
  bulkImportPicksAction: async (items: (typeof imports)[number]) => {
    imports.push(items);
    return { success: true, imported: items.length, skipped: 0, errors: [], unmatchedGames: [], doubleheaderBothFinal: [], duplicatesSkipped: [], farFutureHeld: [], enteredLive: [] };
  },
  bulkImportParlaysAction: async (items: (typeof parlayImports)[number]) => {
    parlayImports.push(items);
    return { success: true, imported: items.length, unmatchedParlays: [], errors: [] };
  },
  bulkImportMlpsAction: async (items: (typeof mlpImports)[number]) => {
    mlpImports.push(items);
    return { success: true, imported: items.length, unmatched: [], duplicates: [], errors: [] };
  },
  previewBulkImportMatches: async () => ({ odds: {}, games: {} }),
  checkDuplicatePicksAction: async () => [],
  previewMissingTotalLines: async () => [],
});
stub("../../server/actions/import-skipped-lines", { logParseSkippedLinesAction: async () => {} });
stub("../../server/actions/recover-unresolved-picks", { recoverUnresolvedPicksAction: async () => ({ recovered: [], stillUnresolved: [], reasons: {} }) });
stub("../../server/actions/get-nfl-roster-names", { getNflRosterFullNamesAction: async () => [] });
stub("../../server/actions/get-import-feed-teams", { getImportFeedTeamsAction: async () => [] });
stub("../../server/actions/capper-name-decisions", { recordCapperNameDecisionAction: async () => {} });
// Every ambiguous name stays a question.
stub("../../lib/resolve-ambiguous-catalog", { autoResolveAmbiguousPicks: async (picks: unknown[]) => ({ picks, logs: [], decisions: {}, stillAmbiguous: [] }) });

const good = (capper: string | null, picks: string[], left: number): ScreenshotReadResult => ({ ok: true, blocks: [{ capper, picks }], pickCount: picks.length, parlayCount: 0, legCount: 0, left });

async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/picks/import" });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.self = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.FormData = win.FormData;
  g.Blob = win.Blob;
  g.getComputedStyle = win.getComputedStyle.bind(win);
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  win.matchMedia = (() => ({ matches: true })) as never;
  win.HTMLElement.prototype.scrollIntoView = () => {};
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { BulkImportForm } = await import("@/components/dashboard/bulk-import-form");
  const act = (fn: () => void | Promise<void>) => React.act(async () => fn());
  const settle = async () => {
    for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };

  const el = win.document.createElement("div");
  win.document.body.appendChild(el);
  const root = createRoot(el);
  await act(() => root.render(React.createElement(BulkImportForm, { existingCapperNames: ["Five Star"], screenshotReadsLeft: 20 })));
  await settle();

  const text = () => el.textContent ?? "";
  const box = () => el.querySelector<HTMLTextAreaElement>("#catalog-text")!;
  const buttons = () => Array.from(el.querySelectorAll<HTMLButtonElement>("button"));
  const button = (label: string | RegExp) =>
    buttons().find((b) => (typeof label === "string" ? (b.textContent ?? "").trim() === label || b.getAttribute("aria-label") === label : label.test(b.textContent ?? "")));
  const click = async (b: Element | undefined | null) => {
    if (!b) throw new Error("no such control");
    await act(() => void (b as HTMLElement).dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
    await settle();
  };
  const type = async (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(() => {
      setter.call(box(), value);
      box().dispatchEvent(new win.Event("input", { bubbles: true }));
    });
  };
  const png = (name: string, mime = "image/png") => new win.File([new Uint8Array([1, 2, 3])], name, { type: mime });
  const zone = () => el.querySelector<HTMLElement>('[data-testid="screenshot-dropzone"]')!;
  const drop = async (files: File[]) => {
    const e = new win.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files } });
    await act(() => void zone().dispatchEvent(e));
    await settle();
    return e;
  };
  const paste = async (files: File[]) => {
    const e = new win.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", { value: { items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f })) } });
    await act(() => void win.dispatchEvent(e));
    await settle();
    return e;
  };
  const pick = async (files: File[]) => {
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: files, configurable: true });
    await act(() => void input.dispatchEvent(new win.Event("change", { bubbles: true })));
    await settle();
  };
  const rows = () => Array.from(el.querySelectorAll("li[data-state]")).map((li) => li.getAttribute("data-state"));
  const tab = (name: string) => buttons().find((b) => b.getAttribute("role") === "tab" && b.textContent === name)!;

  // ---- Paste text stays as it was ----
  eq("Paste text is the default tab", [tab("Paste text").getAttribute("aria-selected"), zone().parentElement!.hidden, !!button(/Drop Catalog/)], ["true", true, true]);
  await paste([png("early.png")]);
  eq("an image pasted on the Paste tab is not read", reads, []);
  await type("Vegas John\nCubs ML");

  await click(tab("Screenshot"));
  eq("Screenshot tab: drop zone, reads left, its own empty box", [zone().parentElement!.hidden, text().includes("20 of 20 screenshot reads left today"), box().value], [false, true, ""]);
  eq("picker: images only, several at once", [el.querySelector('input[type="file"]')!.getAttribute("accept"), el.querySelector<HTMLInputElement>('input[type="file"]')!.multiple], ["image/png,image/jpeg,image/webp", true]);
  check("every screenshot control is at least 44px", [tab("Paste text"), tab("Screenshot"), button("Choose images")!].every((b) => b.className.includes("min-h-[44px]")));
  check("light and dark styles", zone().className.includes("bg-brand-50/40") && zone().className.includes("dark:bg-brand-500/5"));

  // ---- Drop ----
  replies = [good("Five Star", ["Heat -2", "Giants +6.5"], 19)];
  const dropEvent = await drop([png("slip.png")]);
  eq("drop: the browser doesn't open the file; one read", [dropEvent.defaultPrevented, reads], [true, ["screenshot.jpg"]]);
  eq("drop: text in the editable box", box().value, "Five Star\nHeat -2\nGiants +6.5");
  check("drop: reads left follows", text().includes("19 of 20 screenshot reads left today"));
  check("drop: the file's row says what was read", text().includes("slip.png") && text().includes("Read 2 picks. Check the text below before previewing."));
  eq("nothing imported or parked by reading", [imports.length, parks.length], [0, 0]);
  await click(button("Remove slip.png"));
  eq("a row can be removed, its text stays", [rows(), box().value.startsWith("Five Star")], [[], true]);

  // ---- Paste and picker ----
  replies = [good(null, ["Yankees ML"], 18)];
  const pasteEvent = await paste([png("image.png")]);
  eq("paste: read, and the default paste is stopped", [reads.length, pasteEvent.defaultPrevented], [2, true]);
  eq("paste: a capper-less pick goes above the others", box().value.split("\n")[0], "Yankees ML");
  check("paste: asks for the capper", text().includes("1 has no capper name: add one above it."));
  const plain = await paste([]);
  eq("a text paste is left alone", [plain.defaultPrevented, reads.length], [false, 2]);

  replies = Array.from({ length: 5 }, (_, i) => good("Five Star", ["Pick" + i + " ML"], 17 - i));
  await pick([1, 2, 3, 4, 5, 6].map((n) => png(`p${n}.png`)).concat(png("anim.gif", "image/gif")));
  eq("picker: five of six read", reads.length, 7);
  check("picker: says what was left out", text().includes("Up to 5 images at a time: 1 more was left out.") && text().includes("anim.gif: only PNG, JPG or WebP images can be read."));

  // ---- One at a time, preview waits ----
  await click(button("Clear"));
  eq("Clear empties the box and the list", [box().value, rows()], ["", []]);
  await type("x");
  replies = ["hold", good("Five Star", ["Cubs ML"], 11)];
  await drop([png("one.png"), png("two.png")]);
  eq("one upload at a time", [reads.length, rows()], [8, ["reading", "waiting"]]);
  check("preview is off while reading", button(/Preview picks|Resolving/)!.disabled);
  await act(() => release!(good("Five Star", ["Heat -2"], 12)));
  await settle();
  eq("then the next", [reads.length, rows(), button(/Preview picks/)!.disabled], [9, ["done", "done"], false]);

  // ---- Errors ----
  await click(button("Clear"));
  replies = [
    { ok: false, error: "unreadable", left: 10 },
    { ok: false, error: "no_picks", left: 9 },
  ];
  await drop([png("blurry.png"), png("meme.png"), png("corrupt.png")]);
  check("unreadable image", text().includes("Couldn't read this image. Try a sharper or less cropped screenshot."));
  check("no picks found", text().includes("No picks found in this screenshot."));
  check("a file the browser can't decode never uploads", text().includes("That file couldn't be read as an image.") && reads.length === 11);
  eq("nothing added to the box by failures", box().value, "");

  await click(button("Clear"));
  replies = [{ ok: false, error: "unavailable", left: 9 }];
  await drop([png("a.png"), png("b.png")]);
  eq("provider down: the rest of the drop isn't sent", [reads.length, rows()], [12, ["failed", "failed"]]);
  check("provider down: says no read was used", text().includes("Screenshot reading isn't available right now.") && text().includes("This didn't use a read."));
  await click(button("Clear"));
  replies = ["throw"];
  await drop([png("c.png")]);
  check("a failed request reads as unavailable", rows()[0] === "failed" && text().includes("Screenshot reading isn't available right now."));

  // ---- Edit, preview, import, Needs review ----
  await click(button("Clear"));
  replies = [good("Five Star", ["Heet -2", "Giants +6.5"], 8)];
  await drop([png("slip2.png")]);
  await type(box().value.replace("Heet", "Heat"));
  await click(button(/Preview picks/));
  check("preview: the edited text is what's parsed", text().includes("Heat -2") && text().includes("Needs your answer (1)"));
  check("preview: says where an unanswered one goes", text().includes("Left unanswered, it goes to Needs review."));
  const importButton = () => button(/^Import \d+ pick/)!;
  eq("preview: button counts both", importButton().textContent, "Import 1 pick · 1 to Needs review");
  eq("preview saves nothing", [imports.length, parks.length], [0, 0]);
  await click(importButton());
  eq("import: only the ready pick", imports.map((i) => i.map((p) => p.raw)), [["Heat -2"]]);
  eq("import: the unanswered one is parked", parks.map((p) => [p.questions.map((q) => [q.type, q.pick.raw]), p.text.includes("Heat -2"), p.requestId.length > 8]), [[[["AMBIGUOUS", "Giants +6.5"]], true, true]]);
  check("result: sent to Needs review, not skipped", text().includes("1 sent to Needs review") && !text().includes("skipped with an ambiguous"), text());
  eq("result: box and read list cleared", [box().value, rows()], ["", []]);

  // Only a question: the button still sends it.
  await type("Five Star\nGiants +6.5");
  await click(button(/Preview picks/));
  await click(button("Send 1 to Needs review"));
  eq("a lone question can be sent", [parks.length, imports[1]], [2, []]);

  parkFails = true;
  await type("Five Star\nGiants +6.5");
  await click(button(/Preview picks/));
  await click(button(/to Needs review$/));
  check("park failure: said plainly, listed as skipped", text().includes("couldn't be sent to Needs review") && text().includes("1 skipped with an ambiguous"));
  eq("park failure: the text is kept for a retry", box().value, "Five Star\nGiants +6.5");
  parkFails = false;

  // The typed path never parks: an unanswered question is skipped, as before.
  await click(tab("Paste text"));
  eq("switching tabs keeps each tab's text", box().value, "Vegas John\nCubs ML");
  await type("Five Star\nHeat -2\nGiants +6.5");
  await click(button(/Drop Catalog/));
  check("typed: old wording", text().includes("won’t be imported") && !text().includes("goes to Needs review"));
  const before = parks.length;
  await click(importButton());
  eq("typed: nothing parked", parks.length, before);
  check("typed: skipped", text().includes("1 skipped with an ambiguous"));

  // ---- Bet slips: one Parlay / Singles choice per slip ----
  await click(tab("Screenshot"));
  await click(button("Clear"));
  const slipRead: ScreenshotReadResult = {
    ok: true,
    blocks: [{ capper: "Five Star", picks: ["2 leg parlay", "NBA Heat ML -150", "NBA Celtics -3.5 -110"] }],
    pickCount: 0,
    parlayCount: 1,
    legCount: 2,
    left: 7,
  };
  replies = [slipRead];
  await drop([png("slip3.png")]);
  check("slip: counted as one parlay with its legs", text().includes("Read 1 parlay (2 legs). Check the text below before previewing."), text());
  await click(button(/Preview picks/));
  const radios = () => Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"][name^="slip-choice-"]'));
  eq("slip: Parlay is offered and is the default for two game-line legs", radios().map((r) => [r.value, r.checked, r.disabled]), [["parlay", true, false], ["singles", false, false]]);
  check("slip: the total is computed from the legs (-150 x -110 = +218)", text().includes("+218 from legs"), text());
  await click(button(/^Import/));
  eq("slip as parlay: one parlay, written lines kept, no single picks", [parlayImports.length, parlayImports[0][0].linesAsWritten, parlayImports[0][0].legs.map((l) => [l.description, l.odds, l.hasExplicitOdds]), imports[imports.length - 1]], [1, true, [["Heat ML", -150, true], ["Celtics -3.5", -110, true]], []]);

  replies = [{ ...slipRead, left: 6 }];
  await drop([png("slip4.png")]);
  await click(button(/Preview picks/));
  await click(radios().find((r) => r.value === "singles"));
  eq("slip: the user can choose singles", radios().map((r) => r.checked), [false, true]);
  const importsBefore = imports.length;
  await click(button(/^Import/));
  eq("slip as singles: each leg its own pick at its own odds, no parlay", [imports.length - importsBefore, imports[imports.length - 1].map((p) => p.raw), parlayImports.length], [1, ["NBA Heat ML -150", "NBA Celtics -3.5 -110"], 1]);

  // Typed text: an MLP line is ONE bet (lib/mlp.ts) - one MLP row with its legs, no Parlay / Singles choice.
  const singlesBefore = imports.length;
  await type("Five Star\nNBA Heat ML + Celtics ML + Knicks ML mlp");
  await click(button(/Preview picks/));
  eq("typed MLP: no Parlay / Singles choice", radios().length, 0);
  check("typed MLP: one MLP row with its leg count", text().includes("MLP · 3 legs"), text());
  check("typed MLP: shows the line as written", text().includes("NBA Heat ML + Celtics ML + Knicks ML mlp"));
  await click(button(/^Import/));
  eq(
    "typed MLP: imported as one MLP with 3 legs - no singles, no parlay",
    [mlpImports.length, mlpImports[0]?.map((m) => [m.capperName, m.lineText, m.legs.length]), imports.slice(singlesBefore).flat().length, parlayImports.length],
    [1, [["Five Star", "NBA Heat ML + Celtics ML + Knicks ML mlp", 3]], 0, 1]
  );

  // ---- Daily cap ----
  await click(tab("Screenshot"));
  await click(button("Clear"));
  replies = [{ ok: false, error: "daily_limit", left: 0 }];
  const had = reads.length;
  await drop([png("d.png"), png("e.png")]);
  eq("cap reached: one call, the rest held", [reads.length - had, rows()], [1, ["failed", "failed"]]);
  check("cap: friendly message and zero left", text().includes("You've used all 20 screenshot reads for today.") && text().includes("0 of 20 screenshot reads left today"));
  eq("cap: picker disabled", button("Choose images")!.disabled, true);
  await drop([png("f.png")]);
  eq("cap: further drops don't call", reads.length - had, 1);

  await act(() => root.unmount());
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
