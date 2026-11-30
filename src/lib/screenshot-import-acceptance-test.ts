// Screenshot import, no network and no database: file selection, joining read text into the editable box and parsing
// it with the real catalog parser, which open questions go to Needs review, and the server's read (cap, refunds,
// error states, the request it sends) with the Anthropic API and the usage counter faked. Run:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/lib/screenshot-import-acceptance-test.ts
import { parseCatalog } from "@/lib/parse-catalog";
import { splitByCapper } from "@/lib/bulk-import-summary";
import {
  SCREENSHOT_DAILY_CAP,
  SCREENSHOT_MAX_INPUT_BYTES,
  SCREENSHOT_MAX_UPLOAD_BYTES,
  addBlocksToText,
  selectScreenshotFiles,
} from "@/lib/screenshot-import";
import { openQuestionFor } from "@/lib/screenshot-review";
import { SCREENSHOT_MODEL } from "@/lib/screenshot-model";
import { reviewSourceLine } from "@/lib/review-card-labels";
import { readScreenshotForUser, sniffImageType, type ScreenshotUsageStore } from "@/server/data/screenshot-read";
import { SCREENSHOT_SCHEMA, buildBlocks, validateReading, type ScreenshotBet } from "@/lib/screenshot-structured";

let failures = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const file = (name: string, type = "image/png", size = 1000) => ({ name, type, size });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);

function fakeUsage(start = 0) {
  const state = { count: start, refunds: 0, days: [] as string[] };
  const store: ScreenshotUsageStore = {
    async reserve(_u, day, cap) {
      state.days.push(day);
      if (state.count >= cap) return null;
      return ++state.count;
    },
    async refund() {
      state.count--;
      state.refunds++;
    },
  };
  return { state, store };
}
// Structured replies (the schema's shape): straight bets as one-leg bets.
const straight = (selection: string, bet = "", odds = "", league = "", units = ""): ScreenshotBet => ({ units, legs: [{ league, selection, bet, odds }] });
const json = (cappers: { name: string; bets: ScreenshotBet[] }[], status = "ok") => JSON.stringify({ status, cappers });
const reply = (text: string, stop = "end_turn", status = 200) =>
  (async () =>
    new Response(
      JSON.stringify(
        status === 200
          ? { type: "message", content: [{ type: "thinking", thinking: "", signature: "" }, { type: "text", text }], stop_reason: stop, usage: { input_tokens: 1200, output_tokens: 40 } }
          : { type: "error", error: { type: "api_error", message: "echo of the request" } },
      ),
      { status, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

async function main() {
  // ---- Files ----
  const picked = selectScreenshotFiles([file("a.png"), file("b.jpg", "image/jpeg"), file("c.webp", "image/webp"), file("d.gif", "image/gif"), file("big.png", "image/png", SCREENSHOT_MAX_INPUT_BYTES + 1)]);
  eq("PNG, JPG and WebP are taken", picked.accepted.map((f) => f.name), ["a.png", "b.jpg", "c.webp"]);
  eq("the others say why", picked.rejected, ["d.gif: only PNG, JPG or WebP images can be read.", "big.png: larger than 5 MB."]);
  eq("exactly 5 MB is fine", selectScreenshotFiles([file("x.png", "image/png", SCREENSHOT_MAX_INPUT_BYTES)]).accepted.length, 1);
  const many = selectScreenshotFiles(Array.from({ length: 7 }, (_, i) => file(`${i}.png`)));
  eq("five at a time", [many.accepted.length, many.rejected], [5, ["Up to 5 images at a time: 2 more were left out."]]);
  eq("image type comes from the bytes", [sniffImageType(PNG), sniffImageType(JPEG), sniffImageType(WEBP), sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))], ["image/png", "image/jpeg", "image/webp", null]);

  // ---- The reply -> blocks -> editable text -> the real parser ----
  const reading = validateReading(
    json([
      { name: "Five Star", bets: [straight("Duke", "-4.5", "-110", "", "2u"), straight("Celtics", "ML", "-165"), straight("Chiefs/Bills", "Over 47.5")] },
      { name: "", bets: [straight("Yankees", "ML")] },
    ])
  );
  const blocks = buildBlocks(reading!).blocks;
  eq("blocks by capper, built from the structured reply", blocks, [
    { capper: "Five Star", picks: ["Duke -4.5 -110 2u", "Celtics ML -165", "Chiefs/Bills Over 47.5"] },
    { capper: null, picks: ["Yankees ML"] },
  ]);
  eq("no bets, no blocks", [buildBlocks(validateReading(json([], "no_picks"))!).blocks, buildBlocks(validateReading(json([{ name: "Five Star", bets: [] }]))!).blocks], [[], []]);
  eq("a leg odds value that is not a price is left off, never replaced", buildBlocks(validateReading(json([{ name: "X", bets: [straight("Duke", "-4.5", "2 units")] }]))!).blocks, [{ capper: "X", picks: ["Duke -4.5"] }]);
  eq("a line break inside a field never adds a line", buildBlocks(validateReading(json([{ name: "X", bets: [straight("Duke\nmore", "-4.5")] }]))!).blocks, [{ capper: "X", picks: ["Duke more -4.5"] }]);
  eq(
    "anything but the schema's exact shape is refused",
    [
      validateReading("CAPPER: X\nDuke -4.5"),
      validateReading(JSON.stringify({ status: "ok", cappers: [], note: "x" })),
      validateReading(json([{ name: "X", bets: [{ units: "", legs: [{ league: "EPL", selection: "A", bet: "ML", odds: "" }] }] }])),
    ],
    [null, null, null]
  );
  const text = addBlocksToText("Vegas John\nCubs ML", blocks);
  eq("unnamed picks go on top, the user's text stays, named blocks follow", text, "Yankees ML\n\nVegas John\nCubs ML\n\nFive Star\nDuke -4.5 -110 2u\nCeltics ML -165\nChiefs/Bills Over 47.5");
  eq("into an empty box", addBlocksToText("", [blocks[0]]), "Five Star\nDuke -4.5 -110 2u\nCeltics ML -165\nChiefs/Bills Over 47.5");
  const parsed = parseCatalog(text, []);
  const split = splitByCapper(parsed.picks);
  eq("the parser reads every line", [parsed.picks.length, parsed.unresolved], [5, []]);
  eq("each pick under the capper the image showed", split.withCapper.map((p) => p.capperName + "|" + p.betType), [
    "Vegas John|MONEYLINE",
    "Five Star|SPREAD",
    "Five Star|MONEYLINE",
    "Five Star|TOTAL",
  ]);
  eq("a pick with no visible capper is held back, never guessed", split.noCapper, ["Yankees ML"]);

  // ---- Which questions go to Needs review ----
  const open = (o: Partial<Parameters<typeof openQuestionFor>[0]>) => openQuestionFor({ idx: 0, ambiguous: false, duplicateSkipped: false, ...o });
  const total = (choice?: "confirm" | "reject") => ({ inferredLine: 47.5, reason: "missing" as const, choice });
  eq("nothing open", open({}), null);
  eq("unanswered team", open({ ambiguous: true }), "AMBIGUOUS");
  eq("unanswered total / rejected / confirmed", [open({ totalLine: total() }), open({ totalLine: total("reject") }), open({ totalLine: total("confirm") })], ["MISSING_TOTAL_LINE", null, null]);
  eq("unanswered far game / skipped / confirmed", [open({ farFuture: {} }), open({ farFuture: { choice: "skip" } }), open({ farFuture: { choice: "import" } })], ["FAR_FUTURE_GAME", null, null]);
  eq("a skipped duplicate stays skipped", open({ duplicateSkipped: true, totalLine: total(), farFuture: {} }), null);
  eq("confirmed total, far game still open", open({ totalLine: total("confirm"), farFuture: {} }), "FAR_FUTURE_GAME");
  eq("skipping the far game also drops its total question", open({ totalLine: total(), farFuture: { choice: "skip" } }), null);
  eq("review card source line", reviewSourceLine({ capperName: "Five Star", source: { type: "SCREENSHOT" }, createdAt: "2026-11-30T07:30:00.000Z" }, true, "America/New_York"), "Five Star · Screenshot · 2:30 AM");

  // ---- The read ----
  const log = console.log;
  const err = console.error;
  const logged: string[] = [];
  const read = async (image: Uint8Array, usage: ScreenshotUsageStore, fetchImpl: typeof fetch, apiKey = "test-key") => {
    console.log = console.error = (...a: unknown[]) => void logged.push(JSON.stringify(a));
    try {
      return await readScreenshotForUser("user-1", image, { usage, fetch: fetchImpl, apiKey, now: new Date("2026-12-01T03:00:00.000Z") });
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  {
    const u = fakeUsage();
    let sent: { url: string; auth: (string | null)[]; body: Record<string, any> } | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const spy = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      sent = { url: String(url), auth: [headers.get("x-api-key"), headers.get("authorization")], body: JSON.parse(init.body as string) };
      return reply(json([{ name: "Five Star", bets: [straight("Duke", "-4.5")] }]))(url);
    }) as unknown as typeof fetch;
    const res = await read(PNG, u.store, spy);
    eq("a good read", res, { ok: true, blocks: [{ capper: "Five Star", picks: ["Duke -4.5"] }], pickCount: 1, parlayCount: 0, legCount: 0, left: SCREENSHOT_DAILY_CAP - 1 });
    const s = sent as unknown as { url: string; auth: (string | null)[]; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    eq("sent to the Anthropic API with the key", [s.url, s.auth], ["https://api.anthropic.com/v1/messages", [null, "Bearer test-key"]]);
    eq("the configured model", [s.body.model, SCREENSHOT_MODEL], [SCREENSHOT_MODEL, "claude-haiku-5-5"]);
    eq("nothing model-specific is sent", Object.keys(s.body).sort(), ["max_tokens", "messages", "model", "output_config", "system"]);
    eq("structured output: the reply is held to the schema", s.body.output_config, { effort: "low", format: { type: "json_schema", schema: JSON.parse(JSON.stringify(SCREENSHOT_SCHEMA)) } });
    eq("the image as base64 with its sniffed type", s.body.messages[0].content[0].source, { type: "base64", media_type: "image/png", data: Buffer.from(PNG).toString("base64") });
    eq("counted on the Eastern day", u.state.days, ["2026-11-30"]);
    eq("logs hold counts only", logged.join("").includes("Five Star") || logged.join("").includes("Duke"), false);
    // logged entries are JSON strings of the console arguments.
    eq("token counts are logged", logged.join("").includes('"inputTokens":1200,"outputTokens":40'), true);
  }
  {
    const u = fakeUsage(SCREENSHOT_DAILY_CAP);
    let calls = 0;
    const res = await read(PNG, u.store, (async () => (calls++, new Response("{}"))) as typeof fetch);
    eq("at the cap: refused, and the model is not called", [res, calls], [{ ok: false, error: "daily_limit", left: 0 }, 0]);
  }
  {
    const u = fakeUsage(19);
    eq("the 20th read goes through", await read(PNG, u.store, reply(json([{ name: "", bets: [straight("Cubs", "ML")] }]))), { ok: true, blocks: [{ capper: null, picks: ["Cubs ML"] }], pickCount: 1, parlayCount: 0, legCount: 0, left: 0 });
  }
  const outages: [string, typeof fetch][] = [
    ["bad key (401)", reply("", "end_turn", 401)],
    ["rate limited (429)", reply("", "end_turn", 429)],
    ["server error (500)", reply("", "end_turn", 500)],
    ["network failure", (async () => { throw new TypeError("fetch failed"); }) as typeof fetch],
  ];
  for (const [label, f] of outages) {
    const u = fakeUsage(3);
    let calls = 0;
    const counted = ((...args: Parameters<typeof fetch>) => (calls++, f(...args))) as typeof fetch;
    const res = await read(PNG, u.store, counted);
    eq(`${label}: unavailable after one attempt, and the read is given back`, [res, u.state.count, u.state.refunds, calls], [{ ok: false, error: "unavailable", left: 17 }, 3, 1, 1]);
  }
  eq("error logs never echo the provider's message", logged.join("").includes("echo of the request"), false);
  {
    const u = fakeUsage(3);
    let calls = 0;
    logged.length = 0;
    const res = await read(PNG, u.store, (async () => (calls++, new Response("{}"))) as typeof fetch, "");
    eq("no API key: not configured, no call, the cap untouched", [res, calls, u.state.days], [{ ok: false, error: "not_configured", left: null }, 0, []]);
    eq("and the log says why", logged.join("").includes("ANTHROPIC_API_KEY is not set"), true);
  }
  const empties: [string, typeof fetch, string][] = [
    ["no picks", reply(json([], "no_picks")), "no_picks"],
    ["ok but no bets", reply(json([{ name: "Five Star", bets: [] }])), "no_picks"],
    ["unreadable", reply(json([], "unreadable")), "unreadable"],
    ["empty reply", reply(""), "unreadable"],
    ["free text instead of the schema", reply("CAPPER: Five Star\nDuke -4.5"), "unreadable"],
    // The real leak (Sharp Picks Consultants): the model's reasoning and self-correction as its reply. Never shown.
    [
      "reasoning text",
      reply(
        'Sharp Picks Consultants\nNCAAB Lindenwood/Mizzou Over 140.5 -110\nWait, the image text reads "LINDENWOOD/MIZZ ST" with "O140.5" and "-110". Correcting to the exact text shown:\n\nSharp Picks Consultants\nNCAAB Lindenwood/Mizz St O140.5 -110'
      ),
      "unreadable",
    ],
    ["JSON with an extra field", reply(JSON.stringify({ status: "ok", cappers: [], reasoning: "I looked closely" })), "unreadable"],
    ["refusal", reply("I can't help", "refusal"), "unreadable"],
    ["cut off", reply(json([{ name: "Five Star", bets: [straight("Duke", "-4.5")] }]), "max_tokens"), "too_long"],
  ];
  for (const [label, f, error] of empties) {
    const u = fakeUsage();
    const res = await read(JPEG, u.store, f);
    eq(`${label}: ${error}, no text, and the read counts`, [res, u.state.count], [{ ok: false, error, left: 19 }, 1]);
  }
  for (const [label, bytes] of [
    ["not an image", new Uint8Array([1, 2, 3, 4])],
    ["empty", new Uint8Array()],
    ["too large", Object.assign(new Uint8Array(SCREENSHOT_MAX_UPLOAD_BYTES + 1), { 0: 0xff, 1: 0xd8, 2: 0xff })],
  ] as const) {
    const u = fakeUsage();
    eq(`${label}: refused before the cap is touched`, [await read(bytes, u.store, reply("x")), u.state.days], [{ ok: false, error: "invalid_image", left: null }, []]);
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
