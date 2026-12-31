// Correctness proof for orderBoardGames (live-scoreboard-ordering.ts) - the
// Live tab's filter + sort. Covers:
//   1. a Final game drops off the board entirely - same-day or carried over -
//      so the sort only ever deals with live vs not-yet-started
//   2. a game that started last night and is still in progress after
//      midnight must stay on the board (it was carried over from yesterday's
//      odds snapshot) - and drop off only once it goes Final
// Run with:
//   npx tsx src/components/live/live-scoreboard-ordering-acceptance-test.ts
//
// Exits non-zero if any assertion fails.
import { orderBoardGames, slateCutoffKey, todaysFinalGames } from "./live-scoreboard-ordering";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}\n   expected ${JSON.stringify(expected)}\n   actual   ${JSON.stringify(actual)}`);
  if (!pass) failures++;
}

const TODAY = "2026-08-29";
// August ET is EDT (UTC-4) - explicit offsets so the day boundary is unambiguous.
const g = (id: string, iso: string, status?: "preview" | "live" | "final") => ({
  id,
  game: { commenceTime: iso },
  score: status ? { status } : undefined,
});
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

// ---- Rule 1 + 2: Finals dropped, then live-above-upcoming, time tiebreak ----

{
  const board = [
    g("upcoming-7pm", "2026-08-29T19:00:00-04:00"), // no score yet
    g("final-1pm", "2026-08-29T13:00:00-04:00", "final"),
    g("live-541pm", "2026-08-29T17:41:00-04:00", "live"),
    g("upcoming-541pm", "2026-08-29T17:41:00-04:00", "preview"),
    g("final-4pm", "2026-08-29T16:00:00-04:00", "final"),
  ];
  expect(
    "finals drop off entirely; remaining = live, then upcoming by start time",
    ids(orderBoardGames(board, TODAY)),
    ["live-541pm", "upcoming-541pm", "upcoming-7pm"]
  );
}

{
  // The regression the previous live-first sort was added for: a live game
  // that started at 1 PM must still sit above a 7 PM game that hasn't started.
  const board = [
    g("upcoming-7pm", "2026-08-29T19:00:00-04:00", "preview"),
    g("live-1pm", "2026-08-29T13:00:00-04:00", "live"),
  ];
  expect("live-above-upcoming is preserved", ids(orderBoardGames(board, TODAY)), ["live-1pm", "upcoming-7pm"]);
}

{
  // A same-day Final now drops off the board too, exactly like a carried-over
  // Final - the live score ticker is where final scores live.
  const board = [
    g("final-1pm", "2026-08-29T13:00:00-04:00", "final"),
    g("upcoming-8pm", "2026-08-29T20:00:00-04:00", "preview"),
  ];
  expect("same-day Final drops off the board", ids(orderBoardGames(board, TODAY)), ["upcoming-8pm"]);
}

// ---- Bug 2: a game that crossed midnight ----

{
  // Started 11 PM yesterday, still in progress at ~2 AM today.
  const crossedMidnight = g("giants-dbacks", "2026-08-28T23:00:00-04:00", "live");
  const board = [g("today-1pm", "2026-08-29T13:00:00-04:00", "preview"), crossedMidnight];
  const out = orderBoardGames(board, TODAY);
  expect("user's case (a): a still-live game from last night stays on the board", ids(out).includes("giants-dbacks"), true);
  expect("...and sorts into the live tier, above today's not-yet-started games", ids(out), ["giants-dbacks", "today-1pm"]);
}

{
  // Same game, once it goes Final: it belongs on its own date now, not
  // today's board.
  const board = [
    g("today-1pm", "2026-08-29T13:00:00-04:00", "preview"),
    g("giants-dbacks", "2026-08-28T23:00:00-04:00", "final"),
  ];
  expect("a carried-over game drops off the board the moment it goes Final", ids(orderBoardGames(board, TODAY)), ["today-1pm"]);
}

{
  // A yesterday game with no live score to go on (postponed, stale in the
  // snapshot, or a score that never matched it) is carried only until
  // UNMATCHED_CARRYOVER_VISIBLE_HOURS (8) after its start - it used to be
  // dropped at midnight, which is what took a still-in-progress game with a
  // mismatched team name off the board (live-carryover-acceptance-test.ts).
  // Both started 7 PM; in start order they sort ahead of today's 1 PM game.
  const board = [
    g("today-1pm", "2026-08-29T13:00:00-04:00", "preview"),
    g("yesterday-ppd", "2026-08-28T19:00:00-04:00", "preview"),
    g("yesterday-no-score", "2026-08-28T19:00:00-04:00"),
  ];
  expect(
    "carried-over games that aren't live stay through 8h after their start",
    ids(orderBoardGames(board, TODAY, new Date("2026-08-29T02:59:00-04:00"))),
    ["yesterday-ppd", "yesterday-no-score", "today-1pm"]
  );
  expect(
    "...and are dropped from then on",
    ids(orderBoardGames(board, TODAY, new Date("2026-08-29T03:00:00-04:00"))),
    ["today-1pm"]
  );
}

// ---- Rule 3: forward window capped to the next slate ----

{
  // The Tennessee State case, board form: today has games; the same team
  // also has a game a week out that the sportsbook already posted a line
  // for. Only the next slate shows - the far game is dropped.
  const board = [
    g("today-sat", "2026-08-29T19:30:00-04:00", "preview"),
    g("sunday", "2026-08-30T16:00:00-04:00", "preview"),
    g("next-thu", "2026-09-03T19:00:00-04:00", "preview"),
    g("next-sat-georgia", "2026-09-05T15:00:00-04:00", "preview"),
    g("week-later", "2026-09-12T15:00:00-04:00", "preview"),
  ];
  expect(
    "forward window: only this weekend's slate shows, next week + beyond dropped",
    ids(orderBoardGames(board, TODAY)),
    ["today-sat", "sunday"]
  );
}

{
  // Off-day: nothing today (Tue 2026-09-01), next games are the Thu-Mon
  // football week. "Next slate" still shows a full board - the anchor is the
  // next game day, not today - and a game 11 days out is still dropped.
  const OFFDAY = "2026-09-01";
  const board = [
    g("thu", "2026-09-03T19:00:00-04:00", "preview"),
    g("fri", "2026-09-04T19:00:00-04:00", "preview"),
    g("sat", "2026-09-05T15:00:00-04:00", "preview"),
    g("sun", "2026-09-06T13:00:00-04:00", "preview"),
    g("mon", "2026-09-07T19:00:00-04:00", "preview"),
    g("far", "2026-09-12T15:00:00-04:00", "preview"),
  ];
  expect(
    "off-day: the whole upcoming Thu-Mon slate shows, not just 'today' (which has nothing)",
    ids(orderBoardGames(board, OFFDAY)),
    ["thu", "fri", "sat", "sun", "mon"]
  );
}

{
  // A still-live carry-over from last night is never pruned by the forward
  // cap (its start date is behind todayKey, well under the cutoff).
  const board = [
    g("today", "2026-08-29T19:00:00-04:00", "preview"),
    g("crossed-midnight", "2026-08-28T23:00:00-04:00", "live"),
    g("far", "2026-09-20T15:00:00-04:00", "preview"),
  ];
  expect("forward cap keeps the live carry-over, still drops the far game", ids(orderBoardGames(board, TODAY)), [
    "crossed-midnight",
    "today",
  ]);
}

{
  // slateCutoffKey directly: anchors on the earliest upcoming game, adds the
  // lookahead, ignores past games; falls back to todayKey with no upcoming.
  expect(
    "slateCutoffKey: anchors on earliest upcoming game + lookahead",
    slateCutoffKey(["2026-08-29T19:00:00-04:00", "2026-09-05T15:00:00-04:00"], TODAY),
    "2026-09-02"
  );
  expect(
    "slateCutoffKey: past games don't move the anchor",
    slateCutoffKey(["2026-08-20T19:00:00-04:00", "2026-09-04T15:00:00-04:00"], TODAY),
    "2026-09-08"
  );
  expect("slateCutoffKey: no upcoming games -> lookahead from today", slateCutoffKey([], TODAY), "2026-09-02");
}

console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
// ---- todaysFinalGames: the Finals chip's list ----

{
  const board = [
    g("final-4pm", "2026-08-29T16:00:00-04:00", "final"),
    g("live-541pm", "2026-08-29T17:41:00-04:00", "live"),
    g("final-1pm", "2026-08-29T13:00:00-04:00", "final"),
    g("final-yesterday", "2026-08-28T22:00:00-04:00", "final"),
    g("upcoming-7pm", "2026-08-29T19:00:00-04:00"),
  ];
  expect("todaysFinalGames: only today's Finals, earliest first", ids(todaysFinalGames(board, TODAY)), ["final-1pm", "final-4pm"]);
}

if (failures > 0) process.exit(1);
