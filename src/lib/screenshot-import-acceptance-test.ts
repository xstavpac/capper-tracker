// Screenshot import, no network and no database: file selection, joining read text into the editable box and parsing
// it with the real catalog parser, which open questions go to Needs review, and the server's read (cap, refunds,
// error states, the request it sends) with the AI Gateway and the usage counter faked. Run:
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
import { parseTranscription, readScreenshotForUser, sniffImageType, type ScreenshotUsageStore } from "@/server/data/screenshot-read";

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
const reply = (text: string, stop = "end_turn", status = 200) =>
  (async () => new Response(JSON.stringify({ content: [{ type: "thinking", thinking: "" }, { type: "text", text }], stop_reason: stop }), { status })) as typeof fetch;
const token = async () => "test-token";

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
  const transcription =
    "CAPPER: Five Star\nDuke -4.5 -110 2u\nCeltics ML -165\nChiefs/Bills Over 47.5\n\nCAPPER: ?\n- Yankees ML\n";
  const blocks = parseTranscription("```\n" + transcription + "```");
  eq("blocks by capper", blocks, [
    { capper: "Five Star", picks: ["Duke -4.5 -110 2u", "Celtics ML -165", "Chiefs/Bills Over 47.5"] },
    { capper: null, picks: ["Yankees ML"] },
  ]);
  eq("markers alone are no picks", [parseTranscription("NO_PICKS"), parseTranscription("CAPPER: Five Star")], [[], []]);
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
  const read = async (image: Uint8Array, usage: ScreenshotUsageStore, fetchImpl: typeof fetch, getToken = token) => {
    console.log = console.error = (...a: unknown[]) => void logged.push(JSON.stringify(a));
    try {
      return await readScreenshotForUser("user-1", image, { usage, fetch: fetchImpl, getToken, now: new Date("2026-12-01T03:00:00.000Z") });
    } finally {
      console.log = log;
      console.error = err;
    }
  };

  {
    const u = fakeUsage();
    let sent: { url: string; auth: string; body: Record<string, any> } | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const spy = (async (url: string, init: RequestInit) => {
      sent = { url, auth: (init.headers as Record<string, string>).authorization, body: JSON.parse(init.body as string) };
      return reply("CAPPER: Five Star\nDuke -4.5")(url);
    }) as unknown as typeof fetch;
    const res = await read(PNG, u.store, spy);
    eq("a good read", res, { ok: true, blocks: [{ capper: "Five Star", picks: ["Duke -4.5"] }], pickCount: 1, left: SCREENSHOT_DAILY_CAP - 1 });
    const s = sent as unknown as { url: string; auth: string; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    eq("sent to the Gateway with the credential", [s.url, s.auth], ["https://ai-gateway.vercel.sh/v1/messages", "Bearer test-token"]);
    eq("the configured model", [s.body.model, SCREENSHOT_MODEL], [SCREENSHOT_MODEL, "anthropic/claude-haiku-5.5"]);
    eq("nothing model-specific is sent", Object.keys(s.body).sort(), ["max_tokens", "messages", "model", "output_config", "system"]);
    eq("the image as base64 with its sniffed type", s.body.messages[0].content[0].source, { type: "base64", media_type: "image/png", data: Buffer.from(PNG).toString("base64") });
    eq("counted on the Eastern day", u.state.days, ["2026-11-30"]);
    eq("logs hold counts only", logged.join("").includes("Five Star") || logged.join("").includes("Duke"), false);
  }
  {
    const u = fakeUsage(SCREENSHOT_DAILY_CAP);
    let calls = 0;
    const res = await read(PNG, u.store, (async () => (calls++, new Response("{}"))) as typeof fetch);
    eq("at the cap: refused, and the model is not called", [res, calls], [{ ok: false, error: "daily_limit", left: 0 }, 0]);
  }
  {
    const u = fakeUsage(19);
    eq("the 20th read goes through", await read(PNG, u.store, reply("CAPPER: ?\nCubs ML")), { ok: true, blocks: [{ capper: null, picks: ["Cubs ML"] }], pickCount: 1, left: 0 });
  }
  const outages: [string, typeof fetch, () => Promise<string>][] = [
    ["card required (403)", reply("", "end_turn", 403), token],
    ["rate limited (429)", reply("", "end_turn", 429), token],
    ["server error (500)", reply("", "end_turn", 500), token],
    ["network failure", (async () => { throw new TypeError("fetch failed"); }) as typeof fetch, token],
    ["no credential", reply("CAPPER: x\nCubs ML"), async () => { throw new Error("no token"); }],
  ];
  for (const [label, f, t] of outages) {
    const u = fakeUsage(3);
    const res = await read(PNG, u.store, f, t);
    eq(`${label}: unavailable, and the read is given back`, [res, u.state.count, u.state.refunds], [{ ok: false, error: "unavailable", left: 17 }, 3, 1]);
  }
  const empties: [string, typeof fetch, string][] = [
    ["no picks", reply("NO_PICKS"), "no_picks"],
    ["unreadable", reply("UNREADABLE"), "unreadable"],
    ["empty reply", reply(""), "unreadable"],
    ["refusal", reply("I can't help", "refusal"), "unreadable"],
    ["cut off", reply("CAPPER: Five Star\nDuke -4.5", "max_tokens"), "too_long"],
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
