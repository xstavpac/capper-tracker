// Proof for ev-stamp.ts (the EV columns a pick is inserted with) and ev-recheck.ts (the ev-check cron's pure
// decisions: request shape and the write-back for one claimed pick).
// Run: npx tsx src/lib/ev-stamp-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { readFileSync } from "node:fs";
import { evBadgeData } from "./ev-badge";
import { EV_UNAVAILABLE_REASONS } from "./ev";
import { evInsertColumns, NO_EV_COLUMNS, type EvStampRow } from "./ev-stamp";
import { EV_BOOKMAKERS, evOddsUrl, marketsForPicks, planEvUpdate, type ClaimedPick } from "./ev-recheck";
import type { EvEvent } from "./ev";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const near = (a: number | null | undefined, b: number, eps: number) => typeof a === "number" && Math.abs(a - b) <= eps;

const now = new Date("2026-12-01T22:00:00Z");
const inHour = new Date("2026-12-01T23:00:00Z");
const ml: EvStampRow = { betType: "MONEYLINE", period: "FULL_GAME", pickedSide: "HOME", betDetail: "Edmonton Oilers ML", odds: -142, oddsSource: "STATED", gameTime: inHour };
const opts = { sportHasOdds: true, now };

// ---- who gets EV ----
{
  const c = evInsertColumns({ ...ml, evImportPct: 3.96, evFairProb: 0.61, evSource: "consensus" }, opts);
  check("ML with import EV -> positive, import = current", c.evStatus === "positive" && c.evImportPct === 3.96 && c.evCurrentPct === 3.96 && c.evSource === "consensus");
  check("checked now; T-20 still to come", c.evCheckedAt?.getTime() === now.getTime() && c.evT20DoneAt === null);
  const neg = evInsertColumns({ ...ml, evImportPct: -2 }, opts);
  check("negative import EV -> negative", neg.evStatus === "negative");
  const zero = evInsertColumns({ ...ml, evImportPct: 0 }, opts);
  check("exactly 0 -> negative (threshold is > 0)", zero.evStatus === "negative");
  const none = evInsertColumns(ml, opts);
  check("eligible but no import number -> unavailable, nothing else", none.evStatus === "unavailable" && none.evImportPct === null && none.evCheckedAt === null);
  const moved = evInsertColumns({ ...ml, betType: "SPREAD", line: -1.5, evSharpLine: -2.5 }, opts);
  check("unavailable keeps the line the market is at", moved.evStatus === "unavailable" && moved.evSharpLine === -2.5);
}
{
  const no = (label: string, row: EvStampRow, o = opts) => {
    const c = evInsertColumns({ ...row, evImportPct: 5 }, o);
    check(label, JSON.stringify(c) === JSON.stringify(NO_EV_COLUMNS), JSON.stringify(c));
  };
  no("prop -> no EV", { ...ml, betType: "PLAYER_PROP", pickedSide: null, betDetail: "McDavid over 1.5 points", line: 1.5 });
  no("1P total -> no EV", { ...ml, betType: "TOTAL", period: "FIRST_PERIOD", pickedSide: null, betDetail: "1P over 1.5", line: 1.5 });
  no("F5 -> no EV", { ...ml, period: "FIRST_HALF" });
  no("NHL regulation 3-way -> no EV", { ...ml, period: "REGULATION" });
  no("team total -> no EV", { ...ml, betType: "TEAM_TOTAL", betDetail: "Oilers over 3.5", line: 3.5 });
  no("NRFI -> no EV", { ...ml, betType: "NRFI", pickedSide: null });
  no("ML with no side -> no EV", { ...ml, pickedSide: null });
  no("total with no over/under -> no EV", { ...ml, betType: "TOTAL", pickedSide: null, betDetail: "Oilers/Jackets 6.5", line: 6.5 });
  no("DEFAULTED (-110 placeholder) -> no EV", { ...ml, oddsSource: "DEFAULTED", odds: -110 });
  no("game already started -> no EV", { ...ml, gameTime: new Date(now.getTime() - 60_000) });
  no("sport with no odds feed -> no EV", ml, { sportHasOdds: false, now });
  no("invalid odds -> no EV", { ...ml, odds: 50 });
}
{
  const t = evInsertColumns({ ...ml, betType: "TOTAL", pickedSide: null, betDetail: "Oilers/Jackets o6.5", line: 6.5 }, opts);
  check("full-game total with o6.5 shorthand -> EV (unavailable until checked)", t.evStatus === "unavailable");
  const unknownSource = evInsertColumns({ ...ml, oddsSource: null }, opts);
  check("unknown oddsSource (manual paths) still gets EV", unknownSource.evStatus === "unavailable");
  const late = evInsertColumns({ ...ml, gameTime: new Date(now.getTime() + 19 * 60_000), evImportPct: 2 }, opts);
  check("imported 19 min before start -> T-20 skipped", late.evT20DoneAt?.getTime() === now.getTime());
  const early = evInsertColumns({ ...ml, gameTime: new Date(now.getTime() + 20 * 60_000), evImportPct: 2 }, opts);
  check("imported exactly 20 min before start -> T-20 still runs", early.evT20DoneAt === null);
}

// ---- request shape ----
{
  const base = { period: "FULL_GAME", pickedSide: "HOME", betDetail: null, line: null };
  check("ML only -> h2h only (1 credit)", JSON.stringify(marketsForPicks([{ ...base, betType: "MONEYLINE" }])) === '["h2h"]');
  check(
    "ML + total + spread -> all three, fixed order",
    JSON.stringify(
      marketsForPicks([
        { ...base, betType: "TOTAL", pickedSide: null, betDetail: "under 221.5", line: 221.5 },
        { ...base, betType: "MONEYLINE" },
        { ...base, betType: "SPREAD", line: -4.5 },
      ])
    ) === '["h2h","spreads","totals"]'
  );
  check("10 bookmakers (one billing region)", EV_BOOKMAKERS.length === 10 && EV_BOOKMAKERS[0] === "pinnacle");
  const url = new URL(
    evOddsUrl({ baseUrl: "https://api.the-odds-api.com/v4", sportKey: "icehockey_nhl", apiKey: "k", markets: ["h2h"], gameTimes: [new Date("2026-12-02T00:10:00.000Z"), new Date("2026-12-02T00:40:00Z")] })
  );
  check("url path", url.pathname === "/v4/sports/icehockey_nhl/odds/");
  check("url bounded to the due starts -15 / +30 min, second precision", url.searchParams.get("commenceTimeFrom") === "2026-12-01T23:55:00Z" && url.searchParams.get("commenceTimeTo") === "2026-12-02T01:10:00Z");
  check("url markets + books", url.searchParams.get("markets") === "h2h" && url.searchParams.get("bookmakers")?.split(",").length === 10);
}

// ---- write-back ----
const HOME = "Edmonton Oilers";
const AWAY = "Columbus Blue Jackets";
const event = (home: number, away: number, book = "pinnacle"): EvEvent => ({
  homeTeam: HOME,
  awayTeam: AWAY,
  bookmakers: [{ key: book, markets: [{ key: "h2h", outcomes: [{ name: HOME, price: home }, { name: AWAY, price: away }] }] }],
});
const claimed = (over: Partial<ClaimedPick> = {}): ClaimedPick => ({
  id: "p1",
  sportName: "NHL",
  homeTeam: HOME,
  awayTeam: AWAY,
  gameTime: inHour,
  betType: "MONEYLINE",
  period: "FULL_GAME",
  pickedSide: "HOME",
  betDetail: "Edmonton Oilers ML",
  line: null,
  odds: -142,
  evStatus: "positive",
  kind: "t20",
  ...over,
});
{
  // Pinnacle -130/+110: fair home ~55.0%; -142 -> negative.
  const flipped = planEvUpdate(claimed(), event(-130, 110), now);
  check("T-20, was positive, now negative -> flipped", flipped.evStatus === "flipped" && (flipped.evCurrentPct ?? 0) < 0 && flipped.evSource === "pinnacle");
  check("T-20 writes no closing number", !("evClosePct" in flipped));
  check("Pinnacle price recorded", flipped.evSharpOdds === -130);
  // Pinnacle -180/+160: fair home ~62.6%; -142 -> ~+6.7%.
  const conf = planEvUpdate(claimed(), event(-180, 160), now);
  check("T-20, still positive -> confirmed", conf.evStatus === "confirmed" && near(conf.evCurrentPct, 6.7, 0.2), String(conf.evCurrentPct));
  const close = planEvUpdate(claimed({ kind: "t2", evStatus: "confirmed" }), event(-180, 160), now);
  check("T-2 writes the closing number = current", close.evStatus === "confirmed" && close.evClosePct === close.evCurrentPct && typeof close.evClosePct === "number");
  const gone = planEvUpdate(claimed({ kind: "t2", evStatus: "confirmed" }), null, now);
  check("T-2 with no event -> status kept, closing number null, no EV numbers", gone.evStatus === "confirmed" && gone.evClosePct === null && !("evCurrentPct" in gone));
  const unavailable = planEvUpdate(claimed({ evStatus: "unavailable" }), event(-180, 160), now);
  check("unavailable at import, + at T-20 -> positive", unavailable.evStatus === "positive");
  const spreadMoved = planEvUpdate(
    claimed({ betType: "SPREAD", line: -1.5, evStatus: "positive" }),
    { homeTeam: HOME, awayTeam: AWAY, bookmakers: [{ key: "pinnacle", markets: [{ key: "spreads", outcomes: [{ name: HOME, price: 120, point: -2.5 }, { name: AWAY, price: -140, point: 2.5 }] }] }] },
    now
  );
  check("line moved -> status kept, moved-to line recorded", spreadMoved.evStatus === "positive" && spreadMoved.evSharpLine === -2.5 && !("evCurrentPct" in spreadMoved));
}

// ---- a price taken from Pinnacle is never checked ----
{
  const sharp: EvStampRow = { ...ml, oddsSource: "MARKET", oddsBook: "pinnacle" };
  for (const [label, evImportPct] of [["negative", -2.4], ["positive", 3.1], ["no", null]] as const) {
    const c = evInsertColumns({ ...sharp, evImportPct }, opts);
    check(
      `Pinnacle-priced, ${label} import number -> unavailable / priced_at_sharp, no numbers`,
      c.evStatus === "unavailable" && c.evUnavailableReason === "priced_at_sharp" && c.evImportPct === null && c.evCurrentPct === null && c.evSharpOdds === null
    );
    check(`Pinnacle-priced, ${label} import number -> no badge`, evBadgeData({ ...c, betType: "MONEYLINE" }) === null);
  }
  const c = evInsertColumns(sharp, opts);
  check("both checks stamped done at insert", c.evT20DoneAt?.getTime() === now.getTime() && c.evT2DoneAt?.getTime() === now.getTime());
  const cron = readFileSync("src/server/data/ev-check.ts", "utf8");
  check("so the cron cannot claim it: both claim queries require evT2DoneAt IS NULL", (cron.match(/AND p\."evT2DoneAt" IS NULL/g) ?? []).length >= 2);

  const fanduel = evInsertColumns({ ...sharp, oddsBook: "fanduel", evImportPct: -2.4 }, opts);
  check("another book's price -> EV as before, still due a check", fanduel.evStatus === "negative" && fanduel.evImportPct === -2.4 && fanduel.evT2DoneAt === undefined);
  const stated = evInsertColumns({ ...ml, oddsSource: "STATED", oddsBook: null, evImportPct: 3.1 }, opts);
  check("a stated price -> EV as before", stated.evStatus === "positive" && stated.evT2DoneAt === undefined);
  const prop = evInsertColumns({ ...sharp, betType: "PLAYER_PROP", pickedSide: null, line: 1.5 }, opts);
  check("a Pinnacle-priced bet with no EV at all stays blank", JSON.stringify(prop) === JSON.stringify(NO_EV_COLUMNS));

  const migration = readFileSync("prisma/migrations/20261227000000_add_ev_reason_priced_at_sharp/migration.sql", "utf8");
  check("the CHECK constraint allows every reason the code writes", EV_UNAVAILABLE_REASONS.every((r) => migration.includes(`'${r}'`)));
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
