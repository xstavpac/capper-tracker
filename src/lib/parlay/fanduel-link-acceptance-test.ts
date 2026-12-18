// Proof for fanduel-link.ts ("Send to FanDuel"). Pure: no DB, no network -
// the Odds API is the two functions in FanDuelDeps, faked here. The FanDuel
// ids and link shapes are the ones a real response carried on 2026-10-12.
//
// Section 5 runs on real FanDuel-only event responses captured 2026-10-13, one
// per league (__fixtures__/fanduel-event-*.json): every market the call asked
// for, with ids, links and prices as returned. Only the far ends of the
// alternate-line ladders are cut (spreads beyond +/-10.5, totals more than 6
// from the main line, team totals more than 5). NBA is a preseason game with
// the three main markets only - nothing here claims NBA period or alternate
// coverage until a regular-season response can be captured.
//
// Section 6 runs on the Odds API's own event listings for basketball_nba and
// basketball_nba_preseason, and FanDuel's moneyline for Trail Blazers @ Kings,
// all captured 2026-10-13 (the regular listing cut at 10-22). That night's
// games were listed under the preseason key only.
// Run with:
//   npx tsx src/lib/parlay/fanduel-link-acceptance-test.ts
import fs from "node:fs";
import { hasKickedOff } from "@/lib/parlay/game-over";
import path from "node:path";
import {
  buildFanDuelBetslipUrl,
  buildFanDuelLink,
  fanDuelLegTarget,
  matchFanDuelOutcome as matchFanDuelOutcomeFull,
  notSentDisplay,
  FANDUEL_BETSLIP_URL,
  type FanDuelDeps,
  type FanDuelEvent,
  type FanDuelLegInput,
  type FanDuelLegResult,
  type FanDuelMarket,
} from "@/lib/parlay/fanduel-link";
import { SPORT_SEASON_CONFIG } from "@/lib/sport-seasons";
import { incompleteSameGameGroups } from "@/lib/parlay/same-game-display";

// The ids and price only: the chosen outcome itself (FanDuelChosenOutcome) is pinned in
// fanduel-neutral-site-side-acceptance-test.ts.
const matchFanDuelOutcome = (...args: Parameters<typeof matchFanDuelOutcomeFull>) => {
  const r = matchFanDuelOutcomeFull(...args);
  if (!("outcome" in r)) return r;
  const { outcome: _chosen, ...rest } = r;
  return rest;
};

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const link = (marketId: string, selectionId: string) =>
  `https://sportsbook.fanduel.com/addToBetslip?marketId=${marketId}&selectionId=${selectionId}`;

// Bills @ Rams as FanDuel listed it: market sids null, the marketId only in
// each outcome's link, the same selectionId for a team in h2h and spreads.
const GAME_MARKETS: FanDuelMarket[] = [
  {
    key: "h2h",
    sid: null,
    outcomes: [
      { name: "Buffalo Bills", price: 154, sid: "50203", link: link("42.612291277", "50203") },
      { name: "Los Angeles Rams", price: -184, sid: "10782388", link: link("42.612291277", "10782388") },
    ],
  },
  {
    key: "spreads",
    sid: null,
    outcomes: [
      { name: "Buffalo Bills", price: -115, point: 3.5, sid: "50203", link: link("42.612291278", "50203") },
      { name: "Los Angeles Rams", price: -105, point: -3.5, sid: "10782388", link: link("42.612291278", "10782388") },
    ],
  },
  {
    key: "totals",
    sid: null,
    outcomes: [
      { name: "Over", price: -110, point: 54.5, sid: "7017916", link: link("42.612291280", "7017916") },
      { name: "Under", price: -108, point: 54.5, sid: "7017917", link: link("42.612291280", "7017917") },
    ],
  },
];
const PROP_MARKETS: FanDuelMarket[] = [
  {
    key: "player_pass_yds",
    sid: null,
    outcomes: [
      { name: "Over", description: "Josh Allen", price: -113, point: 244.5, sid: "16503660", link: link("42.613952802", "16503660") },
      { name: "Under", description: "Josh Allen", price: -113, point: 244.5, sid: "16503661", link: link("42.613952802", "16503661") },
      { name: "Over", description: "Matthew Stafford", price: -113, point: 278.5, sid: "11889883", link: link("42.613952801", "11889883") },
      { name: "Under", description: "Matthew Stafford", price: -113, point: 278.5, sid: "11889882", link: link("42.613952801", "11889882") },
    ],
  },
];

// ---------------------------------------------------------------------
// 1. Outcome matcher
// ---------------------------------------------------------------------
check(
  "moneyline: the team's h2h outcome, marketId read from its link",
  matchFanDuelOutcome({ marketKeys: ["h2h"], outcomeName: "Buffalo Bills" }, GAME_MARKETS),
  { status: "matched", selection: { marketId: "42.612291277", selectionId: "50203" }, price: 154 }
);
check(
  "spread +3.5: the dog's spread outcome (same selectionId as its moneyline, different marketId)",
  matchFanDuelOutcome({ marketKeys: ["spreads"], outcomeName: "Buffalo Bills", point: 3.5 }, GAME_MARKETS),
  { status: "matched", selection: { marketId: "42.612291278", selectionId: "50203" }, price: -115 }
);
check(
  "spread -3.5: the favorite's spread outcome",
  matchFanDuelOutcome({ marketKeys: ["spreads"], outcomeName: "Los Angeles Rams", point: -3.5 }, GAME_MARKETS),
  { status: "matched", selection: { marketId: "42.612291278", selectionId: "10782388" }, price: -105 }
);
check(
  "spread with the sign flipped is a different bet: line unavailable",
  matchFanDuelOutcome({ marketKeys: ["spreads"], outcomeName: "Buffalo Bills", point: -3.5 }, GAME_MARKETS).status,
  "line_unavailable"
);
check(
  "total Over 54.5",
  matchFanDuelOutcome({ marketKeys: ["totals"], outcomeName: "Over", point: 54.5 }, GAME_MARKETS),
  { status: "matched", selection: { marketId: "42.612291280", selectionId: "7017916" }, price: -110 }
);
check(
  "total Under 54.5",
  matchFanDuelOutcome({ marketKeys: ["totals"], outcomeName: "Under", point: 54.5 }, GAME_MARKETS),
  { status: "matched", selection: { marketId: "42.612291280", selectionId: "7017917" }, price: -108 }
);
check(
  "total at another line is never matched to the posted one",
  matchFanDuelOutcome({ marketKeys: ["totals"], outcomeName: "Over", point: 53.5 }, GAME_MARKETS),
  { status: "line_unavailable", reason: "Line unavailable — FanDuel isn't offering this exact line right now." }
);
check(
  "player prop Over: that player's own market",
  matchFanDuelOutcome({ marketKeys: ["player_pass_yds"], outcomeName: "Over", description: "Josh Allen", point: 244.5 }, PROP_MARKETS),
  { status: "matched", selection: { marketId: "42.613952802", selectionId: "16503660" }, price: -113 }
);
check(
  "player prop Under, name matched whatever its case or punctuation",
  matchFanDuelOutcome({ marketKeys: ["player_pass_yds"], outcomeName: "Under", description: "matthew stafford", point: 278.5 }, PROP_MARKETS),
  { status: "matched", selection: { marketId: "42.613952801", selectionId: "11889882" }, price: -113 }
);
check(
  "player prop at the other player's line: line unavailable",
  matchFanDuelOutcome({ marketKeys: ["player_pass_yds"], outcomeName: "Over", description: "Josh Allen", point: 278.5 }, PROP_MARKETS).status,
  "line_unavailable"
);
check(
  "a near-miss player name is not a match",
  matchFanDuelOutcome({ marketKeys: ["player_pass_yds"], outcomeName: "Over", description: "Josh Allan", point: 244.5 }, PROP_MARKETS).status,
  "not_found"
);
check(
  "a market FanDuel didn't return: not found",
  matchFanDuelOutcome({ marketKeys: ["player_rush_yds"], outcomeName: "Over", description: "Josh Allen", point: 30.5 }, PROP_MARKETS),
  { status: "market_unavailable", reason: "Market unavailable — no rushing yards market for this game right now." }
);

const twoCandidates: FanDuelMarket[] = [
  ...GAME_MARKETS,
  { key: "totals", sid: null, outcomes: [{ name: "Over", price: -120, point: 54.5, sid: "999", link: link("42.700000001", "999") }] },
];
check(
  "two different selections fit: ambiguous, neither is picked",
  matchFanDuelOutcome({ marketKeys: ["totals"], outcomeName: "Over", point: 54.5 }, twoCandidates),
  { status: "ambiguous", reason: "More than one FanDuel selection fits this pick." }
);
check(
  "the same selection listed twice is one candidate",
  matchFanDuelOutcome({ marketKeys: ["totals"], outcomeName: "Over", point: 54.5 }, [GAME_MARKETS[2], GAME_MARKETS[2]]).status,
  "matched"
);

const idsOf = (m: FanDuelMarket[]) => matchFanDuelOutcome({ marketKeys: ["h2h"], outcomeName: "Buffalo Bills" }, m);
const h2hWith = (outcome: Partial<FanDuelMarket["outcomes"][number]>, sid: string | null = null): FanDuelMarket[] => [
  { key: "h2h", sid, outcomes: [{ name: "Buffalo Bills", price: 154, ...outcome }] },
];
check(
  "a market sid, when the feed has one, is used with the outcome sid",
  idsOf(h2hWith({ sid: "50203" }, "42.5")),
  { status: "matched", selection: { marketId: "42.5", selectionId: "50203" }, price: 154 }
);
check("no link and no market sid: no marketId, not sent", idsOf(h2hWith({ sid: "50203" })).status, "not_found");
check(
  "a link that isn't FanDuel's is never read for ids",
  idsOf(h2hWith({ sid: "50203", link: "https://fanduel.com.evil.example/addToBetslip?marketId=42.1&selectionId=50203" })).status,
  "not_found"
);
check("sid and link disagreeing on the selection: not sent", idsOf(h2hWith({ sid: "50203", link: link("42.1", "777") })).status, "not_found");
check("an id that isn't a number is not sent", idsOf(h2hWith({ sid: "50203", link: link("42.1%26x%3D1", "50203") })).status, "not_found");

// ---------------------------------------------------------------------
// 2. URL builder
// ---------------------------------------------------------------------
const one = buildFanDuelBetslipUrl([{ marketId: "42.612291277", selectionId: "50203" }])!;
check("1 leg: indexed [0] only", decodeURIComponent(one), FANDUEL_BETSLIP_URL + "?marketId[0]=42.612291277&selectionId[0]=50203");

const three = buildFanDuelBetslipUrl([
  { marketId: "42.612291277", selectionId: "50203" },
  { marketId: "42.614182869", selectionId: "50211" },
  { marketId: "42.613952802", selectionId: "16503660" },
])!;
check(
  "3 legs: marketId[n] and selectionId[n] paired, in leg order",
  Array.from(new URL(three).searchParams.entries()),
  [
    ["marketId[0]", "42.612291277"],
    ["selectionId[0]", "50203"],
    ["marketId[1]", "42.614182869"],
    ["selectionId[1]", "50211"],
    ["marketId[2]", "42.613952802"],
    ["selectionId[2]", "16503660"],
  ]
);
check(
  "host and path are fixed",
  [new URL(one).origin + new URL(one).pathname, new URL(three).origin + new URL(three).pathname],
  ["https://account.sportsbook.fanduel.com/sportsbook/addToBetslip", "https://account.sportsbook.fanduel.com/sportsbook/addToBetslip"]
);
check("no legs: no link", buildFanDuelBetslipUrl([]), null);

// ---------------------------------------------------------------------
// 3. Pick -> market and outcome
// ---------------------------------------------------------------------
const NOW = new Date("2026-10-12T20:00:00Z");
const KICKOFF = "2026-10-13T00:15:00Z";
function leg(over: Partial<FanDuelLegInput>): FanDuelLegInput {
  return {
    pickId: "p1",
    sportKey: "americanfootball_nfl",
    leagueName: "NFL",
    betType: "MONEYLINE",
    period: "FULL_GAME",
    betDetail: "Bills ML",
    line: null,
    homeTeam: "Los Angeles Rams",
    awayTeam: "Buffalo Bills",
    gameTime: KICKOFF,
    odds: 150,
    onBoard: true,
    ...over,
  };
}
const BILLS = { team: "Buffalo Bills", opponent: "Los Angeles Rams" };
const RAMS = { team: "Los Angeles Rams", opponent: "Buffalo Bills" };
const GUARDIANS = { team: "Cleveland Guardians", opponent: "Tampa Bay Rays" };
const RED_WINGS = { team: "Detroit Red Wings", opponent: "New Jersey Devils" };
const target = (over: Partial<FanDuelLegInput>) => {
  const t = fanDuelLegTarget(leg(over));
  return t.ok ? t.target : "unsupported";
};
check("moneyline on the away team", target({}), { marketKey: "h2h", outcome: { team: BILLS } });
check("spread on the home team: its own signed line, more points is the easier way", target({ betType: "SPREAD", betDetail: "Rams -3.5", line: -3.5 }), {
  marketKey: "spreads",
  altMarketKey: "alternate_spreads",
  outcome: { team: RAMS },
  point: -3.5,
  easier: "higher",
  maxLineMove: Infinity,
});
check("spread with no stored line reads it from the text", target({ betType: "SPREAD", betDetail: "Bills +3.5" }), {
  marketKey: "spreads",
  altMarketKey: "alternate_spreads",
  outcome: { team: BILLS },
  point: 3.5,
  easier: "higher",
  maxLineMove: Infinity,
});
check("total Under: a higher line is the easier way", target({ betType: "TOTAL", betDetail: "Under 54.5", line: 54.5 }), {
  marketKey: "totals",
  altMarketKey: "alternate_totals",
  outcome: { name: "Under" },
  point: 54.5,
  easier: "higher",
  maxLineMove: Infinity,
});
check("total Over: a lower line is the easier way", target({ betType: "TOTAL", betDetail: "Over 54.5", line: 54.5 }), {
  marketKey: "totals",
  altMarketKey: "alternate_totals",
  outcome: { name: "Over" },
  point: 54.5,
  easier: "lower",
  maxLineMove: Infinity,
});
const propTarget = target({ betType: "PLAYER_PROP", betDetail: "Josh Allen Over 244.5 Passing Yards" });
check("passing-yards prop Over: its _alternate market, line may move", propTarget === "unsupported" ? propTarget : { ...propTarget, maxLineMove: Math.round(propTarget.maxLineMove! * 100) / 100 }, {
  marketKey: "player_pass_yds",
  altMarketKey: "player_pass_yds_alternate",
  outcome: { name: "Over" },
  player: "Josh Allen",
  point: 244.5,
  maxLineMove: Infinity,
  easier: "lower",
});
check("passing touchdowns: exact line only", target({ betType: "PLAYER_PROP", betDetail: "Josh Allen Over 1.5 Passing TDs" }), {
  marketKey: "player_pass_tds",
  altMarketKey: "player_pass_tds_alternate",
  outcome: { name: "Over" },
  player: "Josh Allen",
  point: 1.5,
});
check("a first-half bet goes to the first-half market, never the full-game one", target({ period: "FIRST_HALF" }), { marketKey: "h2h_h1", outcome: { team: BILLS } });
check("NFL first-half spread has its own alternate market; a quarter has none", [target({ betType: "SPREAD", betDetail: "Bills +0.5", line: 0.5, period: "FIRST_HALF" }), target({ betType: "TOTAL", betDetail: "Over 9.5", line: 9.5, period: "FIRST_QUARTER" })], [
  { marketKey: "spreads_h1", altMarketKey: "alternate_spreads_h1", outcome: { team: BILLS }, point: 0.5, easier: "higher", maxLineMove: Infinity },
  { marketKey: "totals_q1", outcome: { name: "Over" }, point: 9.5, easier: "lower", maxLineMove: 0.5 },
]);
check("team total: the team's own market, the team where a prop has its player", target({ betType: "TEAM_TOTAL", betDetail: "Bills Over 24.5", line: 24.5 }), {
  marketKey: "team_totals",
  altMarketKey: "alternate_team_totals",
  outcome: { name: "Over" },
  team: BILLS,
  point: 24.5,
  easier: "lower",
  maxLineMove: Infinity,
});
check("a team total naming neither team, and NRFI, are not sent", [target({ betType: "TEAM_TOTAL", betDetail: "Team Total Over 24.5", line: 24.5 }), target({ betType: "NRFI", betDetail: "NRFI" })], ["unsupported", "unsupported"]);
const reason = (over: Partial<FanDuelLegInput>) => {
  const t = fanDuelLegTarget(leg(over));
  return t.ok ? "sendable" : t.reason;
};
const ncaaf = { sportKey: "americanfootball_ncaaf", leagueName: "NCAAF" };
const mlb = { sportKey: "baseball_mlb", leagueName: "MLB", homeTeam: "Tampa Bay Rays", awayTeam: "Cleveland Guardians" };
const nhl = { sportKey: "icehockey_nhl", leagueName: "NHL", homeTeam: "Detroit Red Wings", awayTeam: "New Jersey Devils" };
check(
  "a period FanDuel doesn't sell for the league is Market unavailable (the reason text)",
  [
    reason({ ...ncaaf, period: "SECOND_HALF" }),
    reason({ period: "SECOND_HALF" }),
    reason({ ...mlb, betDetail: "Guardians ML", period: "FIRST_QUARTER" }),
    reason({ ...mlb, betType: "TEAM_TOTAL", betDetail: "Guardians Team Total Over 1.5", line: 1.5, period: "FIRST_HALF" }),
    reason({ sportKey: "basketball_wnba", leagueName: "WNBA", period: "FIRST_HALF" }),
    reason({ betType: "PLAYER_PROP", betDetail: "Josh Allen Over 120.5 Passing Yards", period: "FIRST_HALF" }),
  ],
  [
    "Market unavailable — no second half bets for NCAAF.",
    "sendable",
    "Market unavailable — no first quarter bets for MLB.",
    "Market unavailable — no team totals for MLB first half.",
    "Market unavailable — no first half bets for WNBA.",
    "Market not supported for NFL yet — only full-game player props.",
  ]
);
const ncaab = { sportKey: "basketball_ncaab", leagueName: "NCAAB", homeTeam: "Pacific Tigers", awayTeam: "Southern Jaguars", odds: -110 };
const PACIFIC = { team: "Pacific Tigers", opponent: "Southern Jaguars" };
check(
  "NCAAB halves: the first-half moneyline, spread (with its alternates) and total; the second half's main markets; no quarters",
  [
    target({ ...ncaab, betDetail: "Pacific 1H ML", period: "FIRST_HALF" }),
    target({ ...ncaab, betType: "SPREAD", betDetail: "Pacific 1st Half -7.5", line: -7.5, period: "FIRST_HALF" }),
    target({ ...ncaab, betType: "TOTAL", betDetail: "1H Over 70.5", line: 70.5, period: "FIRST_HALF" }),
    target({ ...ncaab, betType: "SPREAD", betDetail: "Pacific 2H -3.5", line: -3.5, period: "SECOND_HALF" }),
    reason({ ...ncaab, period: "FIRST_QUARTER" }),
    reason({ ...ncaab, betType: "TEAM_TOTAL", betDetail: "Pacific 1H Team Total Over 35.5", line: 35.5, period: "FIRST_HALF" }),
  ],
  [
    { marketKey: "h2h_h1", outcome: { team: PACIFIC } },
    { marketKey: "spreads_h1", altMarketKey: "alternate_spreads_h1", outcome: { team: PACIFIC }, point: -7.5, easier: "higher", maxLineMove: Infinity },
    { marketKey: "totals_h1", altMarketKey: "alternate_totals_h1", outcome: { name: "Over" }, point: 70.5, easier: "lower", maxLineMove: 0.5 },
    { marketKey: "spreads_h2", outcome: { team: PACIFIC }, point: -3.5, easier: "higher", maxLineMove: Infinity },
    "Market unavailable — no first quarter bets for NCAAB.",
    "Market unavailable — no team totals for NCAAB first half.",
  ]
);
check(
  "period keys: MLB first five, NHL periods, the hockey 3-way moneyline and its draw",
  [
    target({ ...mlb, betDetail: "Guardians F5 ML", period: "FIRST_HALF" }),
    target({ ...nhl, betType: "TOTAL", betDetail: "Over 1.5 First Period", line: 1.5, period: "FIRST_PERIOD" }),
    target({ ...nhl, betDetail: "Red Wings ML", period: "THIRD_PERIOD" }),
    target({ ...nhl, betDetail: "Red Wings 3-way ML", period: "REGULATION" }),
    target({ ...nhl, betDetail: "Devils Red Wings Draw", period: "REGULATION" }),
    target({ ...mlb, betType: "TEAM_TOTAL", betDetail: "Guardians Team Total Under 4.5", line: 4.5 }),
  ],
  [
    { marketKey: "h2h_1st_5_innings", outcome: { team: GUARDIANS } },
    { marketKey: "totals_p1", altMarketKey: "alternate_totals_p1", outcome: { name: "Over" }, point: 1.5, easier: "lower", maxLineMove: 0.5 },
    { marketKey: "h2h_p3", outcome: { team: RED_WINGS } },
    { marketKey: "h2h_3_way", outcome: { team: RED_WINGS } },
    { marketKey: "h2h_3_way", outcome: { name: "Draw" } },
    { marketKey: "team_totals", outcome: { name: "Under" }, team: GUARDIANS, point: 4.5, easier: "higher", maxLineMove: 0.5 },
  ]
);
check("a moneyline naming neither team", target({ betDetail: "ML" }), "unsupported");
check("a total with no Over/Under", target({ betType: "TOTAL", betDetail: "Total 54.5", line: 54.5 }), "unsupported");
check("a league the odds feed doesn't carry", target({ sportKey: null, leagueName: "ATP" }), "unsupported");

// ---------------------------------------------------------------------
// 4. Legs -> link: live games, one call per event, only the needed markets
// ---------------------------------------------------------------------
const EVENTS: Record<string, FanDuelEvent[]> = {
  americanfootball_nfl: [
    { id: "evt-buf-lar", sportKey: "americanfootball_nfl", homeTeam: "Los Angeles Rams", awayTeam: "Buffalo Bills", commenceTime: KICKOFF },
    { id: "evt-sea-den", sportKey: "americanfootball_nfl", homeTeam: "Denver Broncos", awayTeam: "Seattle Seahawks", commenceTime: "2026-10-16T00:15:00Z" },
    // Under way at NOW (kicked off 17:00Z): the listing carries in-play events.
    { id: "evt-nyg-dal", sportKey: "americanfootball_nfl", homeTeam: "Dallas Cowboys", awayTeam: "New York Giants", commenceTime: "2026-10-12T17:00:00Z" },
  ],
};
// Synthetic in-play ids (no live capture yet): the same shape as the pre-game ones.
const DAL_LIVE_MARKETS: FanDuelMarket[] = [
  {
    key: "h2h",
    sid: null,
    outcomes: [
      { name: "Dallas Cowboys", price: -400, sid: "60101", link: link("42.690000001", "60101") },
      { name: "New York Giants", price: 300, sid: "60102", link: link("42.690000001", "60102") },
    ],
  },
];
const DEN_MARKETS: FanDuelMarket[] = [
  {
    key: "h2h",
    sid: null,
    outcomes: [
      { name: "Denver Broncos", price: 132, sid: "50211", link: link("42.614182869", "50211") },
      { name: "Seattle Seahawks", price: -156, sid: "50213", link: link("42.614182869", "50213") },
    ],
  },
];
// Every leg any scenario below gets back, for the "no empty reason" check.
const ALL_RESULTS: FanDuelLegResult[] = [];
async function build(legs: FanDuelLegInput[], deps: FanDuelDeps) {
  const built = await buildFanDuelLink(legs, deps);
  ALL_RESULTS.push(...built.legs);
  return built;
}

function fakeDeps(now: Date) {
  const calls: { events: string[]; odds: { eventId: string; marketKeys: string[] }[] } = { events: [], odds: [] };
  const deps: FanDuelDeps = {
    now,
    async getEvents(sportKey) {
      calls.events.push(sportKey);
      return EVENTS[sportKey] ?? [];
    },
    async getEventMarkets(_sportKey, eventId, marketKeys) {
      calls.odds.push({ eventId, marketKeys });
      const all =
        eventId === "evt-buf-lar" ? [...GAME_MARKETS, ...PROP_MARKETS] : eventId === "evt-sea-den" ? DEN_MARKETS : eventId === "evt-nyg-dal" ? DAL_LIVE_MARKETS : [];
      return all.filter((m) => marketKeys.includes(m.key));
    },
  };
  return { deps, calls };
}

// ---------------------------------------------------------------------
// 5. Real FanDuel responses (2026-10-13): alternates, team totals, periods
// ---------------------------------------------------------------------
type Capture = { id: string; sport_key: string; commence_time: string; home_team: string; away_team: string; bookmakers: { key: string; markets: FanDuelMarket[] }[] };
const capture = (name: string): Capture => JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", "fanduel-event-" + name + ".json"), "utf8"));
const CAPTURES = { NFL: capture("nfl"), NCAAF: capture("ncaaf"), NHL: capture("nhl"), MLB: capture("mlb"), NBA: capture("nba-preseason") };
const SPORT_KEYS = { NFL: "americanfootball_nfl", NCAAF: "americanfootball_ncaaf", NHL: "icehockey_nhl", MLB: "baseball_mlb", NBA: "basketball_nba" };
type League = keyof typeof CAPTURES;
const marketsOf = (league: League) => CAPTURES[league].bookmakers[0].markets;

// The feed as it answered: an event's markets filtered to the keys asked for.
function captureDeps() {
  const calls: Record<string, string[][]> = {};
  const deps: FanDuelDeps = {
    now: new Date("2026-10-13T20:00:00Z"),
    async getEvents(sportKey) {
      return (Object.keys(CAPTURES) as League[])
        .filter((l) => CAPTURES[l].sport_key === sportKey)
        .map((l) => ({ id: CAPTURES[l].id, sportKey, homeTeam: CAPTURES[l].home_team, awayTeam: CAPTURES[l].away_team, commenceTime: CAPTURES[l].commence_time }));
    },
    async getEventMarkets(sportKey, eventId, marketKeys) {
      const league = (Object.keys(CAPTURES) as League[]).find((l) => CAPTURES[l].sport_key === sportKey && CAPTURES[l].id === eventId)!;
      calls[league] = [...(calls[league] ?? []), marketKeys];
      return marketsOf(league).filter((m) => marketKeys.includes(m.key));
    },
  };
  return { deps, calls };
}
function realLeg(league: League, pickId: string, over: Partial<FanDuelLegInput>): FanDuelLegInput {
  const c = CAPTURES[league];
  return {
    pickId,
    sportKey: SPORT_KEYS[league],
    leagueName: league,
    betType: "TOTAL",
    period: "FULL_GAME",
    betDetail: pickId,
    line: null,
    homeTeam: c.home_team,
    awayTeam: c.away_team,
    gameTime: c.commence_time,
    odds: -110,
    onBoard: true,
    ...over,
  };
}
// [status, FanDuel's price, sentLine, reason] per leg, and the ids in the link.
async function send(legs: FanDuelLegInput[]) {
  const { deps, calls } = captureDeps();
  const built = await build(legs, deps);
  return {
    legs: Object.fromEntries(built.legs.map((l) => [l.pickId, [l.status, l.fanDuelOdds, l.sentLine, l.reason]])),
    ids: built.url ? Array.from(new URL(built.url).searchParams.values()) : [],
    calls,
  };
}

async function realResponses() {
  // --- NCAAF: FIU @ Jacksonville State. Main spread FIU +2.5, main total 43.5.
  const fiu = await send([
    realLeg("NCAAF", "FIU +7.5", { betType: "SPREAD", line: 7.5 }),
    realLeg("NCAAF", "Jacksonville State Team Total Under 23.5", { betType: "TEAM_TOTAL", line: 23.5 }),
    realLeg("NCAAF", "Jacksonville State First Half Moneyline", { betType: "MONEYLINE", period: "FIRST_HALF" }),
    realLeg("NCAAF", "FIU 2H ML", { betType: "MONEYLINE", period: "SECOND_HALF" }),
  ]);
  check("FIU +7.5 with the main spread at +2.5: the exact line on the alternate market, at the alternate's own price (-230, not the main +102)", fiu.legs["FIU +7.5"], ["matched", -230, null, null]);
  check("team total Under 23.5: Jacksonville State's own team-total market", fiu.legs["Jacksonville State Team Total Under 23.5"], ["matched", -120, null, null]);
  check("first-half moneyline: the h2h_h1 market", fiu.legs["Jacksonville State First Half Moneyline"], ["matched", -138, null, null]);
  check("NCAAF second half, which FanDuel doesn't sell, never reaches the feed", fiu.legs["FIU 2H ML"], ["market_unavailable", null, null, "Market unavailable — no second half bets for NCAAF."]);
  check("the link: alternate-spread, team-total and first-half selections, in leg order", [fiu.ids[0], fiu.ids[1], fiu.ids[2], fiu.ids[3], fiu.ids[5]], ["42.615585290", "61300718", "42.615585266", "7017917", "4943282"]);
  check("credits: one main call for the three markets, one alternate call for the one leg that missed", fiu.calls, {
    NCAAF: [["h2h_h1", "spreads", "team_totals"], ["alternate_spreads"]],
  });

  // --- NHL: Devils @ Red Wings. Main total 6.5; alternates every .5 from 2.5 to 11.5.
  const wings = await send([
    realLeg("NHL", "Red Wings Over 5.5", { line: 5.5 }),
    realLeg("NHL", "Blackhawks Over 6", { betDetail: "Over 6", line: 6 }),
    realLeg("NHL", "Under 6", { line: 6 }),
    realLeg("NHL", "Over 13", { line: 13 }),
    realLeg("NHL", "Over 13.5", { line: 13.5 }),
    realLeg("NHL", "Over 1", { line: 1 }),
    realLeg("NHL", "Devils Red Wings Over 1.5 First Period", { line: 1.5, period: "FIRST_PERIOD" }),
    realLeg("NHL", "Red Wings Team Total Under 2.5", { betType: "TEAM_TOTAL", line: 2.5 }),
    realLeg("NHL", "Red Wings 3-way ML", { betType: "MONEYLINE", period: "REGULATION" }),
  ]);
  check("Over 5.5 with the main total at 6.5: exact on the alternate market", wings.legs["Red Wings Over 5.5"], ["matched", -142, null, null]);
  check("tie-break, Over 6 between 5.5 and 6.5: an Over takes the LOWER line, at that line's price", wings.legs["Blackhawks Over 6"], [
    "adjusted",
    -142,
    { pick: 6, fanDuel: 5.5, side: "Over", worse: false, quality: "better", delta: -0.5 },
    null,
  ]);
  check("tie-break, Under 6: an Under takes the HIGHER line - 6.5, the main market's own selection and price", wings.legs["Under 6"], [
    "adjusted",
    -140,
    { pick: 6, fanDuel: 6.5, side: "Under", worse: false, quality: "better", delta: 0.5 },
    null,
  ]);
  // PR C: full-game NHL totals of 13, 13.5 and 1 are no NHL line at all (ambiguous-line-plausibility: 4.5-8.5), so the
  // final check stops them before the ladder: never sent, never as a worse line. (The 0.5 hockey cap itself is proven
  // on a real line in fanduel-generator-guards-acceptance-test.ts: 6 -> 7.5.)
  check("Over 13: not an NHL full-game line - Needs clarification, not sent", wings.legs["Over 13"], ["needs_clarification", null, null, "Needs clarification — a total of 13 isn't a real NHL line, so this pick may be stored on the wrong game. Fix the pick and send again."]);
  check("Over 13.5: the same", wings.legs["Over 13.5"], ["needs_clarification", null, null, "Needs clarification — a total of 13.5 isn't a real NHL line, so this pick may be stored on the wrong game. Fix the pick and send again."]);
  check("Over 1 (the ladder's only nearby price is Over 2.5 at -6000): Needs clarification, never sent as a worse line", wings.legs["Over 1"], ["needs_clarification", null, null, "Needs clarification — a total of 1 isn't a real NHL line, so this pick may be stored on the wrong game. Fix the pick and send again."]);
  check("first-period total: the totals_p1 market", wings.legs["Devils Red Wings Over 1.5 First Period"], ["matched", -122, null, null]);
  check(
    "no opposite side: FanDuel has Red Wings 2.5 only as an Over - the Under looks only at UNDER lines (nearest 3.5, 1.0 away, past the hockey cap), never at Over 2.5",
    wings.legs["Red Wings Team Total Under 2.5"],
    ["line_unavailable", null, null, "Line unavailable — FanDuel's closest line is Under 3.5, more than 0.5 away from your pick."]
  );
  check("hockey 3-way moneyline: the h2h_3_way market", wings.legs["Red Wings 3-way ML"], ["matched", 140, null, null]);
  check("the selections sent, in leg order (the three cap-busting legs and the team total have none)", wings.ids.slice(0, 8), [
    "42.615952772", "8359772", // Over 5.5 (alternate)
    "42.615952772", "8359772", // Over 6 -> Over 5.5
    "42.615070889", "7017912", // Under 6 -> Under 6.5 (main)
    "42.615952730", "7017911", // 1P Over 1.5
  ]);
  check("credits: the first-period total and the 3-way hit on the main call, so only the two alternate keys the missed legs need are bought", wings.calls, {
    NHL: [["h2h_3_way", "team_totals", "totals", "totals_p1"], ["alternate_team_totals", "alternate_totals"]],
  });

  // Matcher level, same response: nothing but the pick's own side is ever a candidate.
  const overOnly = marketsOf("NHL")
    .filter((m) => m.key === "totals" || m.key === "alternate_totals")
    .map((m) => ({ ...m, outcomes: m.outcomes.filter((o) => o.name === "Over") }));
  check(
    "no opposite side: with only Overs on the board an Under is Market unavailable, even at a line the Over has",
    matchFanDuelOutcome({ marketKeys: ["totals", "alternate_totals"], outcomeName: "Under", point: 6.5, maxLineMove: 0.5, easier: "higher" }, overOnly),
    { status: "market_unavailable", reason: "Market unavailable — this total selection isn't posted right now." }
  );
  check(
    "no opposite side: New Jersey's spread is never a match for Detroit's at the same number",
    matchFanDuelOutcome({ marketKeys: ["spreads"], outcomeName: "Detroit Red Wings", point: 1.5 }, marketsOf("NHL")).status,
    "line_unavailable"
  );
  check(
    "no other market: a team total is never filled from the game total",
    matchFanDuelOutcome(
      { marketKeys: ["team_totals", "alternate_team_totals"], outcomeName: "Over", description: "Detroit Red Wings", point: 6.5, maxLineMove: 0.5, easier: "lower" },
      marketsOf("NHL").filter((m) => m.key.includes("totals") && !m.key.includes("team"))
    ),
    { status: "market_unavailable", reason: "Market unavailable — no team total market for this game right now." }
  );
  check(
    "a tie with nothing to say which way is easier is ambiguous, not a coin flip",
    matchFanDuelOutcome({ marketKeys: ["totals", "alternate_totals"], outcomeName: "Over", point: 6, maxLineMove: 1.5 }, marketsOf("NHL")).status,
    "ambiguous"
  );
  check(
    "the main line is in the alternate market too, under other ids: the main market's selection is the one used",
    matchFanDuelOutcome({ marketKeys: ["totals", "alternate_totals"], outcomeName: "Over", point: 6.5 }, marketsOf("NHL")),
    { status: "matched", selection: { marketId: "42.615070889", selectionId: "7017911" }, price: 114 }
  );

  // --- MLB: Guardians @ Rays. Team totals 3.5 each; FanDuel has no alternate team totals.
  const guardians = await send([
    realLeg("MLB", "Guardians Team Total Under 4.5", { betType: "TEAM_TOTAL", line: 4.5 }),
    realLeg("MLB", "Guardians Team Total Under 5.5", { betType: "TEAM_TOTAL", line: 5.5 }),
    realLeg("MLB", "Guardians F5 ML", { betType: "MONEYLINE", period: "FIRST_HALF" }),
    realLeg("MLB", "F5 Under 4", { line: 4, period: "FIRST_HALF" }),
  ]);
  check("Guardians Team Total Under 4.5 would go at Under 3.5 (1.0 away, harder to win): past the MLB cap - Line unavailable", guardians.legs["Guardians Team Total Under 4.5"], [
    "line_unavailable",
    null,
    null,
    "Line unavailable — FanDuel's closest line is Under 3.5, more than 0.5 away from your pick.",
  ]);
  check("the same team total 2.0 away is Line unavailable", guardians.legs["Guardians Team Total Under 5.5"], ["line_unavailable", null, null, "Line unavailable — FanDuel's closest line is Under 3.5, more than 0.5 away from your pick."]);
  check(
    "a game FanDuel has no team totals for says so",
    matchFanDuelOutcome(
      { marketKeys: ["team_totals"], outcomeName: "Under", description: "Cleveland Guardians", point: 4.5, maxLineMove: 0.5, easier: "higher" },
      marketsOf("MLB").filter((m) => m.key !== "team_totals")
    ),
    { status: "market_unavailable", reason: "Market unavailable — no team total market for this game right now." }
  );
  check("first-five moneyline: the h2h_1st_5_innings market", guardians.legs["Guardians F5 ML"], ["matched", 104, null, null]);
  check("first-five Under 4 between 3.5 and 4.5: the higher line, from the first-five alternates", guardians.legs["F5 Under 4"]?.[2], { pick: 4, fanDuel: 4.5, side: "Under", worse: false, quality: "better", delta: 0.5 });
  check("credits: no alternate call for the team totals (MLB has none) - only the first-five alternate totals", guardians.calls, {
    MLB: [["h2h_1st_5_innings", "team_totals", "totals_1st_5_innings"], ["alternate_totals_1st_5_innings"]],
  });

  // --- NFL: Seahawks @ Broncos. First-half spread Seattle -1.5, with first-half alternates.
  const hawks = await send([
    realLeg("NFL", "Seahawks 1H -3.5", { betType: "SPREAD", line: -3.5, period: "FIRST_HALF" }),
    realLeg("NFL", "2H Over 19.5", { line: 19.5, period: "SECOND_HALF" }),
    realLeg("NFL", "Seahawks -3", { betType: "SPREAD", line: -3 }),
    realLeg("NFL", "Seahawks -4", { betType: "SPREAD", line: -4 }),
  ]);
  check("first-half alternate spread, second-half total", [hawks.legs["Seahawks 1H -3.5"], hawks.legs["2H Over 19.5"]], [
    ["matched", 138, null, null],
    ["matched", -125, null, null],
  ]);
  check("tie-break, spread -3 between -2.5 and -3.5: a spread takes MORE points (-2.5), the main market's selection", hawks.legs["Seahawks -3"], [
    "adjusted",
    -120,
    { pick: -3, fanDuel: -2.5, side: null, worse: false, quality: "better", delta: 0.5 },
    null,
  ]);
  check("tie-break, spread -4 between -3.5 and -4.5: -3.5", hawks.legs["Seahawks -4"]?.[2], { pick: -4, fanDuel: -3.5, side: null, worse: false, quality: "better", delta: 0.5 });

  // --- NBA (preseason capture): the main markets only. Period and alternate
  // coverage is wired but unverified, so nothing is asserted about it here.
  const cavs = await send([
    realLeg("NBA", "Magic +1.5", { betType: "SPREAD", line: 1.5 }),
    realLeg("NBA", "Cavaliers ML", { betType: "MONEYLINE" }),
    realLeg("NBA", "Under 228.5", { line: 228.5 }),
  ]);
  check("NBA main markets match as before, on one call - found under the preseason key the capture came from", [cavs.legs, cavs.calls], [
    { "Magic +1.5": ["matched", -110, null, null], "Cavaliers ML": ["matched", -122, null, null], "Under 228.5": ["matched", -105, null, null] },
    { NBA: [["h2h", "spreads", "totals"]] },
  ]);
}

// ---------------------------------------------------------------------
// 5b. Live games: sent like any other leg, with the line FanDuel has in play
// ---------------------------------------------------------------------
// The 2026-10-27 slip: five NHL legs in games under way. The ids and in-play
// lines are synthetic (no in-play capture yet), in the same shape as the
// pre-game captures: market sid null, the marketId in each outcome's link.
async function liveGames() {
  const LIVE_NOW = new Date("2026-10-28T02:40:00Z");
  const PUCK_DROP = "2026-10-28T02:00:00Z";
  const nhlEvent = (id: string, awayTeam: string, homeTeam: string): FanDuelEvent => ({ id, sportKey: "icehockey_nhl", homeTeam, awayTeam, commenceTime: PUCK_DROP });
  const overs = (marketId: string, lines: number[]) =>
    lines.map((point, i) => ({ name: "Over", price: -110 + i * 40, point, sid: marketId.slice(-3) + String(point * 10), link: link(marketId, marketId.slice(-3) + String(point * 10)) }));
  const events = [
    nhlEvent("evt-ott-vgk", "Ottawa Senators", "Vegas Golden Knights"),
    nhlEvent("evt-ana-uta", "Anaheim Ducks", "Utah Mammoth"),
    nhlEvent("evt-sjs-chi", "San Jose Sharks", "Chicago Blackhawks"),
    nhlEvent("evt-cbj-stl", "Columbus Blue Jackets", "St. Louis Blues"),
  ];
  // Per event, per market key: what FanDuel has in play right now.
  const inPlay: Record<string, FanDuelMarket[]> = {
    // Two goals in: the main total moved 6.5 -> 7.5, and the ladder starts there.
    "evt-ott-vgk": [
      {
        key: "h2h",
        sid: null,
        outcomes: [
          { name: "Vegas Golden Knights", price: -210, sid: "70201", link: link("42.700000201", "70201") },
          { name: "Ottawa Senators", price: 172, sid: "70202", link: link("42.700000201", "70202") },
        ],
      },
      { key: "totals", sid: null, outcomes: overs("42.700000202", [7.5]) },
      { key: "alternate_totals", sid: null, outcomes: overs("42.700000203", [7.5, 8.5, 9.5]) },
    ],
    // Four goals in: nothing left within 1.5 of the pick's 6.5.
    "evt-ana-uta": [
      { key: "totals", sid: null, outcomes: overs("42.700000302", [8.5]) },
      { key: "alternate_totals", sid: null, outcomes: overs("42.700000303", [8.5, 9.5]) },
    ],
    // The totals market is posted but suspended (no outcomes) and the ladder is down.
    "evt-sjs-chi": [{ key: "totals", sid: null, outcomes: [] }],
    // No totals market in play at all.
    "evt-cbj-stl": [],
  };
  const calls: { eventId: string; marketKeys: string[] }[] = [];
  const deps: FanDuelDeps = {
    now: LIVE_NOW,
    getEvents: async (sportKey) => (sportKey === "icehockey_nhl" ? events : []),
    getEventMarkets: async (_s, eventId, marketKeys) => {
      calls.push({ eventId, marketKeys });
      return (inPlay[eventId] ?? []).filter((m) => marketKeys.includes(m.key));
    },
  };
  const nhlLeg = (pickId: string, e: FanDuelEvent, over: Partial<FanDuelLegInput>): FanDuelLegInput => ({
    pickId,
    sportKey: "icehockey_nhl",
    leagueName: "NHL",
    betType: "TOTAL",
    period: "FULL_GAME",
    betDetail: "Over 6.5",
    line: 6.5,
    homeTeam: e.homeTeam,
    awayTeam: e.awayTeam,
    gameTime: PUCK_DROP,
    gameStatus: "live",
    odds: -115,
    onBoard: true,
    ...over,
  });
  const legs = [
    nhlLeg("Senators o7", events[0], { betDetail: "Over 7", line: 7 }),
    nhlLeg("Golden Knights ML", events[0], { betType: "MONEYLINE", betDetail: "Golden Knights ML", line: null, odds: -180 }),
    nhlLeg("Ducks o6.5", events[1], {}),
    nhlLeg("Sharks o6.5", events[2], {}),
    nhlLeg("Blue Jackets o6.5", events[3], {}),
  ];
  const built = await build(legs, deps);
  const byPick = Object.fromEntries(built.legs.map((l) => [l.pickId, [l.status, l.fanDuelOdds, l.sentLine, l.reason]]));

  check("live, line moved o7 -> 7.5 (inside the hockey cap): sent as adjusted, both lines shown, flagged as the harder line", byPick["Senators o7"], [
    "adjusted",
    -110,
    { pick: 7, fanDuel: 7.5, side: "Over", worse: true, quality: "worse", delta: 0.5 },
    null,
  ]);
  check("live moneyline: matched at FanDuel's in-play price", byPick["Golden Knights ML"], ["matched", -210, null, null]);
  check("live, past the movement limit: the real reason, not 'add on FanDuel'", byPick["Ducks o6.5"], [
    "line_unavailable",
    null,
    null,
    "Line unavailable — FanDuel's closest line is Over 8.5, more than 0.5 away from your pick.",
  ]);
  check("live, FanDuel posts no line (market suspended): the selection isn't posted", byPick["Sharks o6.5"], [
    "market_unavailable",
    null,
    null,
    "Market unavailable — this total selection isn't posted right now.",
  ]);
  check("live, no totals market in play at all: says the market isn't offered", byPick["Blue Jackets o6.5"], [
    "market_unavailable",
    null,
    null,
    "Market unavailable — no total market for this game right now.",
  ]);
  check("no live leg is told to add itself on FanDuel", built.legs.filter((l) => /add (it )?on FanDuel/i.test(l.reason ?? "")), []);
  check("the link: the same-game pair, in leg order, at the in-play ids (Over 7.5 from the main market, which has that line)", Array.from(new URL(built.url!).searchParams.values()), [
    "42.700000202", "20275", // Senators o7 -> Over 7.5
    "42.700000201", "70201", // Golden Knights ML
  ]);
  check("every live event is asked for its markets at send time; the alternate ladder only for legs the main market missed", calls.sort((x, y) => x.eventId.localeCompare(y.eventId) || x.marketKeys.join().localeCompare(y.marketKeys.join())), [
    { eventId: "evt-ana-uta", marketKeys: ["alternate_totals"] },
    { eventId: "evt-ana-uta", marketKeys: ["totals"] },
    { eventId: "evt-cbj-stl", marketKeys: ["alternate_totals"] },
    { eventId: "evt-cbj-stl", marketKeys: ["totals"] },
    { eventId: "evt-ott-vgk", marketKeys: ["alternate_totals"] },
    { eventId: "evt-ott-vgk", marketKeys: ["h2h", "totals"] },
    { eventId: "evt-sjs-chi", marketKeys: ["alternate_totals"] },
    { eventId: "evt-sjs-chi", marketKeys: ["totals"] },
  ]);

  // The same-game notice reads which picks are in the link: with live legs
  // sent, Senators @ Golden Knights is whole (2 of 2) and not named.
  const slip = legs.map((l) => ({ pickId: l.pickId, gameId: l.homeTeam, gameLabel: l.awayTeam + " @ " + l.homeTeam }));
  const sentIds = new Set(built.legs.filter((l) => l.status === "matched" || l.status === "adjusted").map((l) => l.pickId));
  check("same-game notice: both live Senators @ Golden Knights legs are sent - no incomplete group", incompleteSameGameGroups(slip, sentIds), []);
  check(
    "same-game notice still names a pair when one of its legs is left out (1 of 2)",
    incompleteSameGameGroups(slip, new Set(["Golden Knights ML"])),
    [{ gameId: "Vegas Golden Knights", gameLabel: "Ottawa Senators @ Vegas Golden Knights", sent: 1, total: 2 }]
  );
}

// ---------------------------------------------------------------------
// 6. Preseason listings (2026-10-13): a league's games under two Odds API keys
// ---------------------------------------------------------------------
type ListedEvent = { id: string; sport_key: string; commence_time: string; home_team: string; away_team: string };
const listing = (name: string): ListedEvent[] => JSON.parse(fs.readFileSync(path.join(__dirname, "__fixtures__", "fanduel-events-" + name + ".json"), "utf8"));
const KINGS = capture("nba-preseason-kings");
const NBA_LISTINGS: Record<string, ListedEvent[]> = { basketball_nba: listing("nba"), basketball_nba_preseason: listing("nba-preseason") };

// The feed as it answered: each key its own listing, and an event's markets
// only under the key it is listed on (the other key is a 404 - checked live
// for the Kings game - which the server turns into null).
function listingDeps(now: Date, listings: Record<string, ListedEvent[] | null>, markets: Record<string, FanDuelMarket[]>) {
  const calls: { events: string[]; odds: string[] } = { events: [], odds: [] };
  const deps: FanDuelDeps = {
    now,
    async getEvents(sportKey) {
      calls.events.push(sportKey);
      const listed = listings[sportKey];
      if (listed === undefined) return [];
      return listed && listed.map((e) => ({ id: e.id, sportKey, homeTeam: e.home_team, awayTeam: e.away_team, commenceTime: e.commence_time }));
    },
    async getEventMarkets(sportKey, eventId, marketKeys) {
      calls.odds.push(sportKey + "/" + eventId);
      const found = markets[sportKey + "/" + eventId];
      return found ? found.filter((m) => marketKeys.includes(m.key)) : null;
    },
  };
  return { deps, calls };
}
const h2hOf = (home: string, away: string): FanDuelMarket[] => [
  { key: "h2h", sid: null, outcomes: [{ name: home, price: -120, sid: "1", link: link("42.1", "1") }, { name: away, price: 100, sid: "2", link: link("42.1", "2") }] },
];

async function preseasonListings() {
  const OCT_13 = new Date("2026-10-13T21:00:00Z");
  const nbaLeg = (pickId: string, over: Partial<FanDuelLegInput>) =>
    leg({ pickId, sportKey: "basketball_nba", leagueName: "NBA", betDetail: pickId, homeTeam: KINGS.home_team, awayTeam: KINGS.away_team, gameTime: KINGS.commence_time, odds: 120, ...over });
  const kingsMarkets = { ["basketball_nba_preseason/" + KINGS.id]: KINGS.bookmakers[0].markets };

  // --- The bug: the Kings game is on the preseason listing only.
  check(
    "the capture: Trail Blazers @ Kings is on the preseason listing and not the regular one",
    Object.fromEntries(Object.entries(NBA_LISTINGS).map(([key, events]) => [key, events.some((e) => e.id === KINGS.id)])),
    { basketball_nba: false, basketball_nba_preseason: true }
  );
  const a = listingDeps(OCT_13, NBA_LISTINGS, kingsMarkets);
  const kings = await build([nbaLeg("Sacramento Kings Moneyline", { betType: "MONEYLINE" })], a.deps);
  check("Sacramento Kings Moneyline: found on the preseason listing and sent at FanDuel's price", kings.legs.map((l) => [l.status, l.fanDuelOdds, l.reason]), [["matched", 122, null]]);
  check("and linked: the Kings' own selection in FanDuel's moneyline market", Array.from(new URL(kings.url!).searchParams.entries()), [
    ["marketId[0]", "42.615692824"],
    ["selectionId[0]", "237470"],
  ]);
  check("both NBA listings are read, and the markets are asked for under the key the game is listed on", a.calls, {
    events: ["basketball_nba", "basketball_nba_preseason"],
    odds: ["basketball_nba_preseason/" + KINGS.id],
  });

  // --- No duplicates. Warriors @ Lakers is on both listings as two different
  // games (10-14 preseason, 10-22 regular); a regular-season game that the
  // preseason key repeats is still one event, under the league's own key.
  const isLakers = (e: ListedEvent) => e.home_team === "Los Angeles Lakers" && e.away_team === "Golden State Warriors";
  const regular = NBA_LISTINGS.basketball_nba.find(isLakers)!;
  const preseason = NBA_LISTINGS.basketball_nba_preseason.find(isLakers)!;
  const lakers = h2hOf("Los Angeles Lakers", "Golden State Warriors");
  const b = listingDeps(
    OCT_13,
    { ...NBA_LISTINGS, basketball_nba_preseason: [...NBA_LISTINGS.basketball_nba_preseason, regular] },
    { ["basketball_nba/" + regular.id]: lakers, ["basketball_nba_preseason/" + preseason.id]: lakers }
  );
  const both = await build(
    [
      nbaLeg("Lakers ML (regular season)", { homeTeam: regular.home_team, awayTeam: regular.away_team, gameTime: regular.commence_time }),
      nbaLeg("Lakers ML (preseason)", { homeTeam: preseason.home_team, awayTeam: preseason.away_team, gameTime: preseason.commence_time }),
    ],
    b.deps
  );
  check("a regular-season game listed under both keys is found once - matched, not 'More than one game fits'", both.legs.map((l) => [l.pickId, l.status, l.reason]), [
    ["Lakers ML (regular season)", "matched", null],
    ["Lakers ML (preseason)", "matched", null],
  ]);
  check("each game's markets are asked for once, under its own key", b.calls.odds.sort(), ["basketball_nba/" + regular.id, "basketball_nba_preseason/" + preseason.id].sort());

  // --- The preseason listing failing is not "not on FanDuel".
  const c = listingDeps(OCT_13, { ...NBA_LISTINGS, basketball_nba_preseason: null }, { ["basketball_nba/" + regular.id]: lakers });
  const preseasonDown = await build(
    [nbaLeg("Kings ML", {}), nbaLeg("Lakers ML", { homeTeam: regular.home_team, awayTeam: regular.away_team, gameTime: regular.commence_time })],
    c.deps
  );
  check("preseason listing unreadable: a game it would hold is Unavailable, never 'Not found'; a regular-season game still goes", preseasonDown.legs.map((l) => [l.status, l.reason]), [
    ["error", "Couldn't reach FanDuel's odds right now - try again."],
    ["matched", null],
  ]);

  // --- Every league with a preseason key in sport-seasons.ts, not just NBA.
  const withPreseason = Object.entries(SPORT_SEASON_CONFIG).filter(([, w]) => w.oddsApiPreseasonKey);
  check("leagues with a preseason key", withPreseason.map(([key]) => key).sort(), ["americanfootball_nfl", "basketball_nba", "icehockey_nhl"]);
  const TEAMS: Record<string, [league: string, home: string, away: string]> = {
    americanfootball_nfl: ["NFL", "Los Angeles Rams", "Buffalo Bills"],
    basketball_nba: ["NBA", "Sacramento Kings", "Portland Trail Blazers"],
    icehockey_nhl: ["NHL", "Detroit Red Wings", "New Jersey Devils"],
  };
  for (const [sportKey, window] of withPreseason) {
    const [leagueName, home, away] = TEAMS[sportKey];
    const preseasonKey = window.oddsApiPreseasonKey!;
    const kickoff = window.seasonStart + "T23:00:00Z";
    const event: ListedEvent = { id: "pre-" + sportKey, sport_key: preseasonKey, commence_time: kickoff, home_team: home, away_team: away };
    const pick = leg({ pickId: sportKey, sportKey, leagueName, betDetail: home + " ML", homeTeam: home, awayTeam: away, gameTime: kickoff });

    const during = listingDeps(new Date(window.seasonStart + "T16:00:00Z"), { [preseasonKey]: [event] }, { [preseasonKey + "/" + event.id]: h2hOf(home, away) });
    const found = await build([pick], during.deps);
    check(sportKey + " preseason: the game is found under " + preseasonKey, [found.legs[0].status, during.calls], [
      "matched",
      { events: [sportKey, preseasonKey], odds: [preseasonKey + "/" + event.id] },
    ]);

    // From regularSeasonStart on, the preseason key is not asked at all.
    const after = listingDeps(new Date(window.regularSeasonStart + "T16:00:00Z"), {}, {});
    await build([{ ...pick, gameTime: window.regularSeasonStart + "T23:00:00Z" }], after.deps);
    check(sportKey + " regular season: only its own listing is read", after.calls.events, [sportKey]);
  }
  const mlb = listingDeps(OCT_13, {}, {});
  await build([leg({ pickId: "mlb", sportKey: "baseball_mlb", leagueName: "MLB", betDetail: "Guardians ML", homeTeam: "Tampa Bay Rays", awayTeam: "Cleveland Guardians", gameTime: "2026-10-14T00:00:00Z" })], mlb.deps);
  check("a league with no preseason key (MLB) reads one listing", mlb.calls.events, ["baseball_mlb"]);
}

// ---------------------------------------------------------------------
// 7. A leg that isn't sent always says why
// ---------------------------------------------------------------------
function noEmptyReasons() {
  const filled = (s: unknown) => typeof s === "string" && s.trim().length > 0;
  const notSent = ALL_RESULTS.filter((l) => l.status !== "matched" && l.status !== "adjusted");
  check(
    "every not-sent leg from every scenario above (" + notSent.length + ") carries its own reason, and shows a label and that sentence",
    notSent.filter((l) => !filled(l.reason) || !filled(notSentDisplay(l).label) || notSentDisplay(l).reason !== l.reason),
    []
  );
  check("every not-sent status is among them (ambiguous: the doubleheader leg)", Array.from(new Set(notSent.map((l) => l.status))).sort(), ["ambiguous", "error", "line_unavailable", "market_unavailable", "needs_clarification", "not_found", "over", "unsupported"]);
  check("no leg in any scenario is told to add itself on FanDuel", ALL_RESULTS.filter((l) => /add (it )?on FanDuel/i.test(l.reason ?? "")), []);

  // What the page shows, whatever comes back: each status this build knows, and
  // ones it doesn't ("adjusted" reaching a page loaded before #254 is a leg
  // with no label and a null reason - the empty grey chip; "live" from a server
  // still on the build before live legs were sent).
  const statuses = ["live", "over", "not_found", "ambiguous", "unsupported", "error", "adjusted", "matched", "some_future_status", ""];
  const reasons = [null, undefined, "", "   ", "Game is over."];
  const blank = statuses
    .flatMap((status) => reasons.map((reason) => ({ status, reason, shown: notSentDisplay({ status, reason }) })))
    .filter((x) => !filled(x.shown.label) || !filled(x.shown.reason));
  check("no status and no reason, known or not, shows an empty chip or an empty sentence (" + statuses.length * reasons.length + " combinations)", blank, []);
  check("a status this build doesn't know", notSentDisplay({ status: "some_future_status", reason: null }), {
    label: "Not sent",
    reason: "Couldn't read FanDuel's answer for this leg - reload the page and check again.",
  });
  check("a known status keeps its own label and reason", notSentDisplay({ status: "not_found", reason: "Couldn't find this game on FanDuel." }), {
    label: "Not found",
    reason: "Couldn't find this game on FanDuel.",
  });
}

// ---------------------------------------------------------------------
// 4b. The game window: same two teams, nearest start within 2 hours
// ---------------------------------------------------------------------
async function eventWindow() {
  const MIN = 60 * 1000;
  const at = (offsetMin: number) => new Date(new Date(KICKOFF).getTime() + offsetMin * MIN).toISOString();
  const ev = (id: string, commenceTime: string): FanDuelEvent => ({ id, sportKey: "americanfootball_nfl", homeTeam: "Los Angeles Rams", awayTeam: "Buffalo Bills", commenceTime });
  const run = async (events: FanDuelEvent[], gameTime = KICKOFF) => {
    const deps: FanDuelDeps = { now: NOW, getEvents: async () => events, getEventMarkets: async (_s, _e, keys) => GAME_MARKETS.filter((m) => keys.includes(m.key)) };
    const built = await build([leg({ pickId: "w", gameTime })], deps);
    return [built.legs[0].status, built.legs[0].reason];
  };

  // Kings @ Blackhawks, 2026-10-27: 7:00 on the board, 7:11 in the feed.
  for (const gap of [10, 11, 20, 119]) check("the feed's start " + gap + " min after the pick's is that game", await run([ev("evt-buf-lar", at(gap))]), ["matched", null]);
  check("the feed's start 11 min BEFORE the pick's is that game", await run([ev("evt-buf-lar", at(-11))]), ["matched", null]);
  check(
    "125 min apart is not that game, and the reason names both times",
    await run([ev("evt-buf-lar", at(125))]),
    ["not_found", "Game time mismatch — FanDuel has this game at 10:20 PM ET; your pick is at 8:15 PM ET."]
  );
  check(
    "the same teams on another day: both times carry their day",
    await run([ev("evt-buf-lar", "2026-10-16T00:15:00Z")]),
    ["not_found", "Game time mismatch — FanDuel has this game at Oct 15, 8:15 PM ET; your pick is at Oct 12, 8:15 PM ET."]
  );
  check("no event for the teams at all", await run([]), ["not_found", "Game not on FanDuel — couldn't find Buffalo Bills @ Los Angeles Rams."]);
  check(
    "another game's event is not the same teams",
    await run([{ ...ev("evt-buf-lar", at(0)), homeTeam: "Denver Broncos" }]),
    ["not_found", "Game not on FanDuel — couldn't find Buffalo Bills @ Los Angeles Rams."]
  );

  // A doubleheader: two events for the same teams.
  check("two same-team events both inside the window: not sent, says so", await run([ev("evt-buf-lar", at(0)), ev("evt-buf-lar-2", at(60))]), [
    "ambiguous",
    "Two games found — couldn't tell which (8:15 PM ET and 9:15 PM ET).",
  ]);
  const hours3 = [ev("evt-buf-lar", at(0)), ev("evt-buf-lar-2", at(180))];
  check("games 3 h apart: the first leg finds the first", await run(hours3), ["matched", null]);
  check("games 3 h apart: the second leg finds the second", await run(hours3, at(180)), ["matched", null]);
  check("a game the feed already has under way is matched even when its start differs", await run([ev("evt-buf-lar", at(-300))], at(-295)), ["matched", null]);
}

async function main() {
  check("kickoff in the future has not kicked off; at or before now it has", [hasKickedOff(KICKOFF, NOW), hasKickedOff(NOW.toISOString(), NOW), hasKickedOff("2026-10-12T19:00:00Z", NOW)], [false, true, true]);

  const billsMl = leg({ pickId: "bills-ml" });
  const allenProp = leg({ pickId: "allen", betType: "PLAYER_PROP", betDetail: "Josh Allen Over 244.5 Passing Yards", odds: -110 });
  const broncosMl = leg({ pickId: "broncos-ml", betDetail: "Broncos ML", homeTeam: "Denver Broncos", awayTeam: "Seattle Seahawks", gameTime: "2026-10-16T00:15:00Z", odds: 132 });
  const over = leg({ pickId: "over", gameStatus: "final", homeTeam: "Dallas Cowboys", awayTeam: "New York Giants", betDetail: "Cowboys ML", gameTime: "2026-10-12T14:00:00Z" });
  const started = leg({ pickId: "started", homeTeam: "Dallas Cowboys", awayTeam: "New York Giants", betDetail: "Cowboys ML", gameTime: "2026-10-12T17:00:00Z" });

  const a = fakeDeps(NOW);
  const built = await build([billsMl, started, broncosMl, allenProp, over], a.deps);
  check(
    "each leg's status, in the order asked",
    built.legs.map((l) => [l.pickId, l.status, l.pickOdds, l.fanDuelOdds]),
    [
      ["bills-ml", "matched", 150, 154],
      ["started", "matched", 150, -400],
      ["broncos-ml", "matched", 132, 132],
      ["allen", "matched", -110, -113],
      ["over", "over", 150, null],
    ]
  );
  check("the live leg is sent like any other, with no reason (+150 pick vs -400 on FanDuel: a warning, not a block)", [built.legs[1].reason, built.legs[1].warning], [null, "Price moved a lot — your pick was +150, FanDuel has -400."]);
  check("the game-over leg says why", built.legs[4].reason, "Game is over.");
  check(
    "the link holds every matched leg, the live one included, in leg order",
    Array.from(new URL(built.url!).searchParams.values()),
    ["42.612291277", "50203", "42.690000001", "60101", "42.614182869", "50211", "42.613952802", "16503660"]
  );
  check("one listing per league", a.calls.events, ["americanfootball_nfl"]);
  check(
    "one odds call per event, for only the markets its legs need - the live game's read at send time, none for the game-over leg",
    a.calls.odds.sort((x, y) => x.eventId.localeCompare(y.eventId)),
    [
      { eventId: "evt-buf-lar", marketKeys: ["h2h", "player_pass_yds"] },
      { eventId: "evt-nyg-dal", marketKeys: ["h2h"] },
      { eventId: "evt-sea-den", marketKeys: ["h2h"] },
    ]
  );

  const b = fakeDeps(NOW);
  const liveAndNrfi = await build([started, leg({ pickId: "nrfi", betType: "NRFI", betDetail: "NRFI" })], b.deps);
  check("a live leg beside an unsupported one: the live leg is in the link, the unsupported one says why", [liveAndNrfi.url, liveAndNrfi.legs.map((l) => l.status), b.calls], [
    buildFanDuelBetslipUrl([{ marketId: "42.690000001", selectionId: "60101" }]),
    ["matched", "unsupported"],
    { events: ["americanfootball_nfl"], odds: [{ eventId: "evt-nyg-dal", marketKeys: ["h2h"] }] },
  ]);
  const b2 = fakeDeps(NOW);
  const nothingSendable = await build([over, leg({ pickId: "nrfi", betType: "NRFI", betDetail: "NRFI" })], b2.deps);
  check("nothing sendable: no link, each leg with a reason, the feed never asked", [nothingSendable.url, nothingSendable.legs.map((l) => l.status), b2.calls], [
    null,
    ["over", "unsupported"],
    { events: [], odds: [] },
  ]);

  const c = fakeDeps(new Date("2026-10-13T00:20:00Z"));
  const afterKickoff = await build([leg({ pickId: "late", gameTime: "2026-10-13T00:25:00Z" })], c.deps);
  check(
    "a leg whose own time is still ahead but whose game the feed has under way is sent",
    [afterKickoff.legs[0].status, afterKickoff.url, c.calls.odds],
    ["matched", buildFanDuelBetslipUrl([{ marketId: "42.612291277", selectionId: "50203" }]), [{ eventId: "evt-buf-lar", marketKeys: ["h2h"] }]]
  );

  const d = fakeDeps(NOW);
  const wrongLine = await build([leg({ pickId: "alt", betType: "SPREAD", betDetail: "Bills +4.5", line: 4.5 }), billsMl], d.deps);
  check(
    "a line the main market doesn't have: the alternate market is asked once, for that leg's key only; with none there, FanDuel's own line is sent and flagged worse",
    [wrongLine.legs.map((l) => [l.status, l.fanDuelOdds, l.sentLine]), d.calls.odds],
    [
      [
        ["adjusted", -115, { pick: 4.5, fanDuel: 3.5, side: null, worse: true, quality: "worse", delta: -1 }],
        ["matched", 154, null],
      ],
      [
        { eventId: "evt-buf-lar", marketKeys: ["h2h", "spreads"] },
        { eventId: "evt-buf-lar", marketKeys: ["alternate_spreads"] },
      ],
    ]
  );
  const d2 = fakeDeps(NOW);
  const farLine = await build([leg({ pickId: "far-line", betType: "SPREAD", betDetail: "Bills +6.5", line: 6.5 }), billsMl], d2.deps);
  check("a far NFL spread (+6.5, FanDuel nearest +3.5) is sent at the nearest line, flagged worse with its distance", [farLine.legs.map((l) => [l.status, l.sentLine]), Array.from(new URL(farLine.url!).searchParams.keys())], [
    [
      ["adjusted", { pick: 6.5, fanDuel: 3.5, side: null, worse: true, quality: "worse", delta: -3 }],
      ["matched", null],
    ],
    ["marketId[0]", "selectionId[0]", "marketId[1]", "selectionId[1]"],
  ]);
  let altCalls = 0;
  const altDown: FanDuelDeps = {
    now: NOW,
    getEvents: async () => EVENTS.americanfootball_nfl,
    getEventMarkets: async (_s, _e, keys) => (keys.includes("alternate_spreads") ? (altCalls++, null) : GAME_MARKETS.filter((m) => keys.includes(m.key))),
  };
  const altFailed = await build([leg({ pickId: "alt", betType: "SPREAD", betDetail: "Bills +4.5", line: 4.5 }), billsMl], altDown);
  check("the alternate call failing is an error on that leg only - no line is guessed from half the picture", [altFailed.legs.map((l) => l.status), altCalls], [["error", "matched"], 1]);

  const e = fakeDeps(NOW);
  const noGame = await build([leg({ pickId: "far", gameTime: "2026-10-13T03:00:00Z" })], e.deps);
  check("same teams hours from the feed's kickoff is not that game", [noGame.legs[0].status, e.calls.odds], ["not_found", []]);

  const down: FanDuelDeps = { now: NOW, getEvents: async () => EVENTS.americanfootball_nfl, getEventMarkets: async () => null };
  const failed = await build([billsMl], down);
  check("the feed failing is an error on the leg, not a match", [failed.url, failed.legs[0].status], [null, "error"]);

  await eventWindow();
  await realResponses();
  await liveGames();
  await preseasonListings();
  noEmptyReasons();

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nALL PASSED");
}

main();
