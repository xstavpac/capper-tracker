// Proof for the EV coverage fixes (Part A): the cron's event matching window, the live-odds guard, the consensus
// fallback when Pinnacle is off the number, and the unavailable reasons a check records.
// Run: npx tsx src/lib/ev-window-acceptance-test.ts
// Exits non-zero if any assertion fails.
import { checkEv, fairProbability, devigTwoWay, type EvBookmaker } from "./ev";
import { EV_EVENT_WINDOW_MIN, matchEvEvent, planEvUpdate, type ClaimedPick, type EvMatchEvent } from "./ev-recheck";
import { evInsertColumns } from "./ev-stamp";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

const HOME = "Boston Celtics";
const AWAY = "Miami Heat";
const h2h = (key: string, home: number, away: number): EvBookmaker => ({
  key,
  markets: [{ key: "h2h", outcomes: [{ name: HOME, price: home }, { name: AWAY, price: away }] }],
});
const totals = (key: string, point: number, over: number, under: number): EvBookmaker => ({
  key,
  markets: [{ key: "totals", outcomes: [{ name: "Over", price: over, point }, { name: "Under", price: under, point }] }],
});
const event = (id: string, commence: string, home = HOME, away = AWAY, bookmakers: EvBookmaker[] = [h2h("pinnacle", -180, 160)]): EvMatchEvent & { id: string } => ({
  id,
  homeTeam: home,
  awayTeam: away,
  commenceTime: commence,
  bookmakers,
});

// Our gameTime 00:00Z (the scheduled tip); the Odds API lists NBA at +10 min.
const gameTime = new Date("2026-12-02T00:00:00Z");
const pick = { homeTeam: HOME, awayTeam: AWAY, gameTime };
const atT20 = new Date("2026-12-01T23:40:00Z");
const atT2 = new Date("2026-12-01T23:58:00Z");

// ---- window ----
check("window is -15 / +30 min", EV_EVENT_WINDOW_MIN.before === 15 && EV_EVENT_WINDOW_MIN.after === 30);

// ---- nearest-start matching ----
{
  // NBA: listed at 00:10Z, ours 00:00Z. The old +-60 s bound never returned it.
  const m = matchEvEvent([event("nba", "2026-12-02T00:10:00Z")], pick, "basketball_nba", atT20);
  check("NBA listed +10 min matches at T-20", m.ok && m.event.id === "nba", JSON.stringify(m));
  const m2 = matchEvEvent([event("nba", "2026-12-02T00:10:00Z")], pick, "basketball_nba", atT2);
  check("NBA listed +10 min matches at T-2", m2.ok && m2.event.id === "nba");
}
{
  // A start the book moved +5 min near tip (NCAAB Missouri/Pitt 00:00 -> 00:05Z), checked at T-2.
  const m = matchEvEvent([event("shift", "2026-12-02T00:05:00Z")], pick, "basketball_ncaab", atT2);
  check("start shifted +5 min near T-2 still matches", m.ok && m.event.id === "shift");
}
{
  // Two listings of the same pair inside the window: the nearest start wins.
  const m = matchEvEvent([event("far", "2026-12-02T00:25:00Z"), event("near", "2026-12-02T00:10:00Z")], pick, "basketball_nba", atT20);
  check("nearest commence_time wins", m.ok && m.event.id === "near");
}
{
  // Another game in the window only: unmatched, not this pick's game.
  const m = matchEvEvent([event("other", "2026-12-02T00:10:00Z", "Chicago Bulls", "Detroit Pistons")], pick, "basketball_nba", atT20);
  check("only other games returned -> event_unmatched", !m.ok && m.reason === "event_unmatched");
  // The same pair outside the window (a repeat matchup the next day) is not this game.
  const late = matchEvEvent([event("tomorrow", "2026-12-03T00:10:00Z")], pick, "basketball_nba", atT20);
  check("same pair outside the window -> event_unmatched", !late.ok && late.reason === "event_unmatched");
  const edge = matchEvEvent([event("edge", "2026-12-02T00:30:00Z")], pick, "basketball_nba", atT20);
  check("+30 min exactly is inside the window", edge.ok);
  const before = matchEvEvent([event("early", "2026-12-01T23:44:00Z")], pick, "basketball_nba", atT20);
  check("-16 min is outside the window", !before.ok && before.reason === "event_unmatched");
}
{
  const m = matchEvEvent([], pick, "basketball_nba", atT20);
  check("empty response -> window_no_event", !m.ok && m.reason === "window_no_event");
}
{
  // Neutral site: the API lists the pair the other way round; returned mirrored into the pick's orientation.
  const m = matchEvEvent([event("rev", "2026-12-02T00:10:00Z", AWAY, HOME)], pick, "basketball_nba", atT20);
  check("reversed listing matches, mirrored to the pick's home/away", m.ok && m.event.homeTeam === HOME && m.event.awayTeam === AWAY);
}

// ---- live-odds guard ----
{
  // The API lists the game at 23:55Z (moved earlier); at T-2 (23:58Z) it has started: in-game odds, discard.
  const m = matchEvEvent([event("live", "2026-12-01T23:55:00Z")], pick, "basketball_nba", atT2);
  check("matched event already started -> event_started (discarded)", !m.ok && m.reason === "event_started");
  const atStart = matchEvEvent([event("now", "2026-12-01T23:58:00Z")], pick, "basketball_nba", atT2);
  check("commence_time exactly now -> discarded", !atStart.ok && atStart.reason === "event_started");
  const claimed: ClaimedPick = {
    id: "p1",
    sportName: "NBA",
    homeTeam: HOME,
    awayTeam: AWAY,
    gameTime,
    betType: "MONEYLINE",
    period: "FULL_GAME",
    pickedSide: "HOME",
    betDetail: "Celtics ML",
    line: null,
    odds: -142,
    evStatus: "positive",
    kind: "t2",
  };
  const u = planEvUpdate(claimed, null, atT2, !m.ok ? m.reason : "event_unmatched");
  check("started event -> no closing number, status kept, reason recorded", u.evClosePct === null && u.evStatus === "positive" && u.evUnavailableReason === "event_started" && !("evCurrentPct" in u), JSON.stringify(u));
  const priced = planEvUpdate(claimed, event("ok", "2026-12-02T00:10:00Z"), atT2);
  check("priced check clears the reason", priced.evUnavailableReason === null && typeof priced.evClosePct === "number");
}

// ---- consensus fallback when Pinnacle is off the number ----
{
  // Pinnacle at 6, four books at 6.5, pick over 6.5 -> consensus price (median devig of the four).
  const books = [
    totals("pinnacle", 6, -115, -105),
    totals("draftkings", 6.5, 110, -130),
    totals("fanduel", 6.5, 105, -125),
    totals("betmgm", 6.5, 100, -120),
    totals("caesars", 6.5, 115, -135),
  ];
  const ev = { homeTeam: HOME, awayTeam: AWAY, bookmakers: books };
  const r = fairProbability(ev, { market: "totals", side: "over", line: 6.5 });
  const probs = [devigTwoWay(110, -130)![0], devigTwoWay(105, -125)![0], devigTwoWay(100, -120)![0], devigTwoWay(115, -135)![0]].sort((a, b) => a - b);
  const mid = (probs[1] + probs[2]) / 2;
  check("Pinnacle at 6, 4 books at 6.5, pick 6.5 -> consensus", r.ok && r.source === "consensus" && r.sharpLine === 6.5 && r.sharpOdds === null && near(r.fairProb, mid, 1e-12), JSON.stringify(r));
  const pinExact = fairProbability({ homeTeam: HOME, awayTeam: AWAY, bookmakers: [totals("pinnacle", 6.5, -110, -110), ...books.slice(1)] }, { market: "totals", side: "over", line: 6.5 });
  check("Pinnacle at the exact line still wins", pinExact.ok && pinExact.source === "pinnacle");
  const two = fairProbability({ homeTeam: HOME, awayTeam: AWAY, bookmakers: books.slice(0, 3) }, { market: "totals", side: "over", line: 6.5 });
  check("Pinnacle off + only 2 books at the line -> line_mismatch at Pinnacle's number", !two.ok && two.reason === "line_mismatch" && two.sharpLine === 6);
  const three = fairProbability({ homeTeam: HOME, awayTeam: AWAY, bookmakers: books.slice(0, 4) }, { market: "totals", side: "over", line: 6.5 });
  check("Pinnacle off + exactly 3 books at the line -> consensus", three.ok && three.source === "consensus");
  // The same fallback reaches every check path: checkEv (import and the cron both call it).
  const c = checkEv(ev, { market: "totals", side: "over", line: 6.5 }, 120);
  check("checkEv uses the consensus fallback", c.ok && c.source === "consensus");
}

// ---- reasons at import ----
{
  const row = { betType: "MONEYLINE", period: "FULL_GAME", pickedSide: "HOME", odds: -110, gameTime: new Date("2026-12-02T03:00:00Z") };
  const now = new Date("2026-12-01T20:00:00Z");
  const unavailable = evInsertColumns({ ...row, evUnavailableReason: "insufficient_books" }, { sportHasOdds: true, now });
  check("import unavailable carries its reason", unavailable.evStatus === "unavailable" && unavailable.evUnavailableReason === "insufficient_books");
  const priced = evInsertColumns({ ...row, evImportPct: 2.5, evUnavailableReason: "line_mismatch" }, { sportHasOdds: true, now });
  check("import with a number has no reason", priced.evStatus === "positive" && priced.evUnavailableReason === null);
  const none = evInsertColumns({ ...row, period: "FIRST_HALF", evUnavailableReason: "market_missing" }, { sportHasOdds: true, now });
  check("no EV at all -> no reason", none.evStatus === null && none.evUnavailableReason === null);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
