// Proof that a UFC draw or no contest settles from ESPN's fight page - run with:
//   npx tsx src/lib/ufc-no-contest-acceptance-test.ts
//
// ESPN's UFC scoreboard says only "Final" for a no contest (UFC 335, Dec 12 2026: Hooper vs Padilla, stopped in round 2
// at 1:28 after two low blows, neither fighter marked the winner). ESPN's fight page for the same card
// (site.web.api.espn.com .../mma/ufc/fightcenter/600061401) puts each bout's method in status.result, grouped by card
// segment (cards / prelims1 / prelims2). The fixtures below copy those shapes.
import {
  needsFightResult,
  eventsNeedingFightResults,
  fightResultsFromFightPage,
  withFightResults,
  ufcEventsToGames,
  gradeFightTotal,
} from "@/lib/ufc-fights";
import { getUfcLiveScores } from "@/server/data/odds";
import { resolveOutcome } from "@/server/data/grading";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${ok ? "" : ` - expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

const NOW = new Date("2026-12-14T20:00:00Z");

function bout(id: string, a: string, b: string, winner: 0 | 1 | 2, opts: { state?: string; detail?: string } = {}) {
  const state = opts.state ?? "post";
  return {
    id,
    date: "2026-12-13T00:00Z",
    status: {
      clock: 88.0,
      displayClock: "1:28",
      period: 2,
      type: { id: "3", name: state === "post" ? "STATUS_FINAL" : "STATUS_SCHEDULED", state, completed: state === "post", description: opts.detail ?? "Final", detail: opts.detail ?? "Final", shortDetail: opts.detail ?? "Final" },
    },
    format: { regulation: { periods: 3 } },
    competitors: [
      { order: 1, winner: winner === 1, athlete: { displayName: a } },
      { order: 2, winner: winner === 2, athlete: { displayName: b } },
    ],
    details: [{ type: { text: "Round End" } }, { type: { text: "Pause Reason Low Blow" } }, { type: { text: "Fight Over" } }],
  };
}

const NC_BOUT = bout("401937587", "Chase Hooper", "Chris Padilla", 0);
const SUB_BOUT = bout("401937588", "Cody Haddon", "Chris Gutierrez", 1);
const DRAW_BOUT = bout("401937590", "Fighter One", "Fighter Two", 0);
const BLANK_BOUT = bout("401937591", "Fighter Three", "Fighter Four", 0);
const SCOREBOARD_EVENT = { id: "600061401", date: "2026-12-12T22:00Z", competitions: [NC_BOUT, SUB_BOUT, DRAW_BOUT, BLANK_BOUT] };
const CLEAN_EVENT = { id: "600061999", date: "2026-12-05T22:00Z", competitions: [bout("1", "A Fighter", "B Fighter", 2)] };

const FIGHT_PAGE = {
  event: { id: "600061401" },
  cards: { main: { competitions: [{ id: "401937588", status: { result: { id: "284", name: "submission", displayName: "Submission", shortDisplayName: "Sub", description: "Rear Naked Choke" } } }] } },
  prelims1: {
    competitions: [
      { id: "401937599", status: { result: {} } },
      { id: "401937587", status: { result: { id: "277", name: "no-contest", displayName: "No Contest", shortDisplayName: "No Contest" } } },
    ],
  },
  prelims2: { competitions: [{ id: "401937590", status: { result: { name: "decision---split-draw", displayName: "Decision - Split Draw" } } }] },
};

// --- Which fights need the fight page ------------------------------------------------------------------------------
check("a Final fight with no winner and no result text needs the fight page", needsFightResult(NC_BOUT), true);
check("a fight with a winner does not", needsFightResult(SUB_BOUT), false);
check("a fight the scoreboard already calls a draw does not", needsFightResult(bout("9", "A", "B", 0, { detail: "Draw" })), false);
check("a fight not yet over does not", needsFightResult(bout("9", "A", "B", 0, { state: "pre" })), false);
check("only the card with an unsettled fight is read, once", eventsNeedingFightResults([SCOREBOARD_EVENT, CLEAN_EVENT, SCOREBOARD_EVENT]), ["600061401"]);
check("nothing is read when every finished fight has a winner", eventsNeedingFightResults([CLEAN_EVENT]), []);

// --- Reading the fight page ----------------------------------------------------------------------------------------
const results = fightResultsFromFightPage(FIGHT_PAGE);
check("the fight page's results are found in every card segment", Array.from(results.keys()).sort(), ["401937587", "401937588", "401937590"]);
check("an empty result object is skipped", results.has("401937599"), false);
check("Hooper vs Padilla reads No Contest", results.get("401937587")?.displayName, "No Contest");
check("a page with no results reads none", fightResultsFromFightPage({ cards: {} }).size, 0);
check("junk reads none", fightResultsFromFightPage(null).size, 0);

// --- Turning the merged card into games ----------------------------------------------------------------------------
const games = ufcEventsToGames(withFightResults([SCOREBOARD_EVENT], results), NOW);
const byId = (id: string) => games.find((g) => g.id === id)!;
check("the no contest now reads 0-0 and is no longer held back", [byId("401937587").scores?.map((s) => s.score), byId("401937587").scoreMissing ?? false], [["0", "0"], false]);
check("a draw from the fight page reads 0-0 too", [byId("401937590").scores?.map((s) => s.score), byId("401937590").scoreMissing ?? false], [["0", "0"], false]);
check("a no-winner fight the page has no result for stays held back", byId("401937591").scoreMissing, true);
check("a fight with a winner is untouched (1-0)", byId("401937588").scores?.map((s) => s.score), ["1", "0"]);
const ncClock = byId("401937587").fightClock!;
check(
  "a round total on a no contest stays pending (settled by hand, as before)",
  gradeFightTotal("Over 1.5", 1.5, { homeScore: 0, awayScore: 0, elapsedSeconds: ncClock.elapsedSeconds, scheduledSeconds: ncClock.scheduledSeconds }),
  null
);

const winnerOnPage = new Map([["401937588", { name: "no-contest", displayName: "No Contest" }]]);
check(
  "a fight page result never overrides a winner the scoreboard names",
  ufcEventsToGames(withFightResults([SCOREBOARD_EVENT], winnerOnPage), NOW).find((g) => g.id === "401937588")!.scores?.map((s) => s.score),
  ["1", "0"]
);
const subOnUnsettled = new Map([["401937591", { name: "submission", displayName: "Submission" }]]);
check(
  "a method that is not a draw or no contest leaves a no-winner fight held back",
  ufcEventsToGames(withFightResults([SCOREBOARD_EVENT], subOnUnsettled), NOW).find((g) => g.id === "401937591")!.scoreMissing,
  true
);

// --- Grading ---------------------------------------------------------------------------------------------------------
const NC_GAME = {
  sportKey: "mma_mixed_martial_arts",
  homeTeam: "Chase Hooper",
  awayTeam: "Chris Padilla",
  homeScore: 0,
  awayScore: 0,
  firstFiveHomeScore: null,
  firstFiveAwayScore: null,
  firstInningHomeScore: null,
  firstInningAwayScore: null,
  linescoreJson: null,
};
const mlPick = (detail: string, side: "HOME" | "AWAY") => ({
  betType: "MONEYLINE", betDetail: detail, pickedSide: side, period: "FULL_GAME", line: null, homeTeam: "Chase Hooper", awayTeam: "Chris Padilla",
});
check("a Padilla moneyline pushes on the no contest", resolveOutcome(mlPick("Chris Padilla ML", "AWAY") as never, NC_GAME as never), "PUSH");
check("a Hooper moneyline pushes too", resolveOutcome(mlPick("Chase Hooper ML", "HOME") as never, NC_GAME as never), "PUSH");

// --- The feed read: one scoreboard range read, one fight page per unsettled card ----------------------------------
async function feedRead(): Promise<void> {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    if (url.includes("/fightcenter/600061401")) return json(FIGHT_PAGE);
    if (url.includes("scoreboard?dates=")) return json({ events: [SCOREBOARD_EVENT] });
    if (url.includes("scoreboard")) return json({ events: [CLEAN_EVENT] });
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  }) as typeof fetch;
  try {
    const feed = await getUfcLiveScores();
    const nc = feed.find((g) => g.id === "401937587");
    check("the feed settles Hooper vs Padilla as 0-0", [nc?.scores?.map((s) => s.score), nc?.scoreMissing ?? false], [["0", "0"], false]);
    check("the recent cards come from one date-range read", calls.filter((u) => /scoreboard\?dates=\d{8}-\d{8}$/.test(u)).length, 1);
    check("the fight page is read once, only for the unsettled card", calls.filter((u) => u.includes("fightcenter")), [
      "https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/fightcenter/600061401",
    ]);
    check("two scoreboard reads in all", calls.filter((u) => u.includes("scoreboard")).length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }

  // The range read failing falls back to yesterday and today, one day each.
  const fallbackCalls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    fallbackCalls.push(url);
    if (/dates=\d{8}-\d{8}/.test(url)) return { ok: false, status: 400, json: async () => ({}) } as Response;
    return { ok: true, status: 200, json: async () => ({ events: [CLEAN_EVENT] }) } as Response;
  }) as typeof fetch;
  try {
    const feed = await getUfcLiveScores();
    check("a failed range read falls back to one read per day", fallbackCalls.filter((u) => /dates=\d{8}$/.test(u)).length, 2);
    check("and still returns the card", feed.length, 1);
    check("no fight page is read when every fight has a winner", fallbackCalls.some((u) => u.includes("fightcenter")), false);
  } finally {
    globalThis.fetch = realFetch;
  }
}

feedRead().then(() => {
  if (failures > 0) {
    console.log(`\n${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
});
