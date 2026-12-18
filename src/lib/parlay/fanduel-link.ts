// "Send to FanDuel" for a built parlay (/parlay): turns each leg into the one
// FanDuel selection it names and builds the betslip link from the ones found.
// Pure - the Odds API calls and the pick rows come in through FanDuelDeps and
// FanDuelLegInput (server/data/fanduel-link.ts), so everything here runs in a
// test with no network and no DB.
//
// Never a guess at the bet: a leg is sent only when exactly one FanDuel outcome
// is the same market, the same period and the same team / Over / Under /
// player. The line is looked for in this order:
//   1. the pick's own line on the main market
//   2. the pick's own line on FanDuel's alternate-lines market
//   3. the nearest line for the same bet across both, within
//      MAX_LINE_MOVE_POINTS / MAX_PROP_LINE_MOVE - sent as "adjusted",
//      with both lines and whether the sent one is harder to win
// Two candidates, a line too far off, or a market FanDuel doesn't sell for the
// league leaves the leg out and says why. The other side of a bet, or another
// market, is never a substitute.
import { extractLine, isAnytimeTdPick, parseAnyPlayerProp, parsePlayerPropLine, totalSideFromText } from "@/lib/bet-line";
import { threeWayWording } from "@/lib/nhl-three-way";
import { derivePickSide } from "@/lib/pick-side";
import { teamNamesMatch } from "@/lib/team-name-match";
import { normalizeName } from "@/lib/fuzzy-match";
import { isSportInSeason, oddsApiRequestKeys, SPORT_SEASON_CONFIG } from "@/lib/sport-seasons";
import { filterPlausibleCandidates } from "@/lib/ambiguous-line-plausibility";
import { NCAAB_D1_TEAMS } from "@/lib/generated/college-teams.generated";
import { hasKickedOff, isGameOver, type GameFeedStatus } from "@/lib/parlay/game-over";
import { resolveFanDuelPlayer } from "@/lib/parlay/fanduel-player-match";
import {
  gameNotOnFanDuel,
  gameTimeMismatch,
  marketLabel,
  marketNotOffered,
  marketNotSupported,
  playerNotMatched,
  playersAmbiguous,
  propSideNotOffered,
  sideNeedsClarification,
  lineUnavailable,
  priceMismatch,
  priceMovedWarning,
  propMarketLabel,
  sameNameOtherSport,
  storedLeagueOutOfSeason,
  storedLineImplausible,
  twoGamesFound,
} from "@/lib/parlay/fanduel-reasons";

export type FanDuelLegStatus =
  | "matched"
  | "adjusted"
  | "over"
  | "not_found"
  | "ambiguous"
  | "needs_clarification"
  | "side_unconfirmed"
  | "market_unavailable"
  | "line_unavailable"
  | "price_mismatch"
  | "unsupported"
  | "error";

// The pick's line and the FanDuel line sent in its place. `side` is null for a
// spread, whose lines are signed for the pick's own team. `worse`: the sent
// line is harder to win than the pick's (Over at a higher number, Under at a
// lower one, a spread with fewer points). `quality` is the same fact in three
// states ("better" = easier to win than the pick, "same" = no change) and
// `delta` is the signed distance (fanDuel - pick), so the UI can say
// "Over 12.5, 5 higher" instead of a bare label.
export type FanDuelLineQuality = "worse" | "better" | "same";
export type FanDuelSentLine = { pick: number; fanDuel: number; side: "Over" | "Under" | null; worse: boolean; quality: FanDuelLineQuality; delta: number };

// Is a sent line easier or harder to win than the pick's? `easier` is the direction a line gets easier.
export function lineQuality(pick: number, sent: number, easier: "lower" | "higher" | undefined): FanDuelLineQuality {
  if (sent === pick || easier === undefined) return "same";
  return (easier === "higher") === sent > pick ? "better" : "worse";
}

export type FanDuelLegResult = {
  pickId: string;
  status: FanDuelLegStatus;
  reason: string | null; // null only for "matched" and "adjusted"
  pickOdds: number | null;
  // FanDuel's current price for the selection actually sent ("matched" and
  // "adjusted" only) - an alternate line's own price, never the main line's.
  fanDuelOdds: number | null;
  sentLine: FanDuelSentLine | null; // "adjusted" only
  // A leg that IS sent but whose price sits far from the pick's (PRICE_MOVED_WARN_GAP). null otherwise.
  warning?: string | null;
  // The selection as FanDuel lists it ("matched" / "adjusted", and a runner blocked by the side check): the runner's
  // own name ("UAB Blazers"), the player or team beside it, the market it came from and its line. Shown in place of
  // the pick's own label, so the panel says what is actually going into the betslip.
  fanDuelSelection?: FanDuelSelectionShown | null;
  // A team-sided leg (moneyline / spread / team total / 3-way): the pick's team, FanDuel's runner, and whether the
  // runner is that team. A runner that is not is never sent; `ok: false` lets the panel flag it red.
  sideCheck?: { pickTeam: string; runner: string; ok: boolean } | null;
  // The ids that went into the betslip link for this leg ("matched" / "adjusted" only): lets the panel rebuild the
  // link from the legs left after one is removed, with no new request. The same ids the url already carries.
  selection?: FanDuelSelection;
};

export type FanDuelSelectionShown = { name: string; description: string | null; market: string; line: number | null };

// FanDuel's selection in words, the way its betslip names it: "UAB Blazers — Moneyline",
// "Rhode Island Rams +3.5 — Spread", "LeBron James Over 25.5 — Points", "Over 145.5 — Total".
export function fanDuelSelectionText(sel: FanDuelSelectionShown): string {
  const overUnder = sel.name === "Over" || sel.name === "Under";
  const line = sel.line === null ? "" : " " + (!overUnder && sel.line > 0 ? "+" : "") + sel.line;
  const who = sel.description ? sel.description + " " + sel.name : sel.name;
  const market = sel.market.charAt(0).toUpperCase() + sel.market.slice(1);
  return who + line + " — " + market;
}

export type FanDuelLinkResponse = { url: string | null; legs: FanDuelLegResult[] };

const NOT_SENT_LABEL: Record<Exclude<FanDuelLegStatus, "matched" | "adjusted">, string> = {
  over: "Game over",
  not_found: "Not found",
  ambiguous: "Ambiguous",
  needs_clarification: "Needs clarification",
  side_unconfirmed: "Couldn't confirm side on FanDuel",
  market_unavailable: "Market unavailable",
  line_unavailable: "Line unavailable",
  price_mismatch: "Potentially incorrect market match",
  unsupported: "Not supported",
  error: "Unavailable",
};

// The chip and the sentence shown for a leg that wasn't sent. Neither is ever
// empty: a status this build doesn't know (a page left open across a deploy
// that added one) or a leg that came back with no reason still says something.
export function notSentDisplay(leg: { status: string; reason?: string | null }): { label: string; reason: string } {
  const label = (NOT_SENT_LABEL as Record<string, string | undefined>)[leg.status];
  const reason = typeof leg.reason === "string" ? leg.reason.trim() : "";
  if (!label) return { label: "Not sent", reason: reason || "Couldn't read FanDuel's answer for this leg - reload the page and check again." };
  return { label, reason: reason || "FanDuel couldn't take this leg right now - check again." };
}

// One leg as the server read it: the pick row's own bet, under the game the
// Live board shows it on (so gameTime is the real kickoff - see
// parlay-slip-picks.ts). sportKey is the Odds API key, null for a league the
// odds feed doesn't carry.
export type FanDuelLegInput = {
  pickId: string;
  sportKey: string | null;
  leagueName: string;
  betType: string;
  period: string;
  betDetail: string | null;
  // Which side import recorded for a moneyline / spread (Pick.pickedSide). Read before the text.
  pickedSide?: "HOME" | "AWAY" | "DRAW" | null;
  // The home/away pickedSide was recorded against: the pick ROW's own teams. They can be the reverse of
  // homeTeam/awayTeam below (the board's game, the Odds API's listing): at a neutral site ESPN, which resolves the
  // pick at import, and the Odds API disagree on who is home. pickedSide is only ever read as a TEAM through these,
  // never as a position on the board's game. Absent: the same as homeTeam/awayTeam.
  sideTeams?: { homeTeam: string; awayTeam: string } | null;
  line: number | null;
  // A player prop's subject and stat as the import stored them (Pick.playerName /
  // Pick.propMarket), when it did. Preferred over reading betDetail's text.
  playerName?: string | null;
  propMarket?: string | null;
  homeTeam: string;
  awayTeam: string;
  gameTime: string;
  // The score feed's status for the game, when the board knew it (game-over.ts).
  gameStatus?: GameFeedStatus | null;
  odds: number;
  // Where `odds` came from (Pick.oddsSource). DEFAULTED is the -110 placeholder, not a price anyone posted:
  // it is never compared with FanDuel's price. Absent = the odds are the pick's own.
  oddsSource?: "STATED" | "MARKET" | "DEFAULTED" | null;
  // False when the board has no game for the pick: its teams and time are the
  // row's own, and that time is the import time when the import matched no game.
  onBoard: boolean;
};

// ---------------------------------------------------------------------
// The betslip link
// ---------------------------------------------------------------------

// Fixed here, never taken from a request or from the feed.
export const FANDUEL_BETSLIP_URL = "https://account.sportsbook.fanduel.com/sportsbook/addToBetslip";

export type FanDuelSelection = { marketId: string; selectionId: string };

// The one place the link's format lives: marketId[n] / selectionId[n], in leg
// order, a single leg as [0]. If FanDuel needs a different encoding, it
// changes here and nowhere else.
export function buildFanDuelBetslipUrl(selections: FanDuelSelection[]): string | null {
  if (selections.length === 0) return null;
  const params = new URLSearchParams();
  selections.forEach((s, i) => {
    params.append(`marketId[${i}]`, s.marketId);
    params.append(`selectionId[${i}]`, s.selectionId);
  });
  return FANDUEL_BETSLIP_URL + "?" + params.toString();
}

// ---------------------------------------------------------------------
// Pick -> the market and outcome it names
// ---------------------------------------------------------------------

// A team-sided bet's team, by name: the pick's own team and the other one in its game. The runner FanDuel sends must
// resolve (teamNamesMatch, sport-scoped) to `team` and not to `opponent`. Never a home/away position.
export type FanDuelTeamPick = { team: string; opponent: string };

// What a leg is looking for in one event's FanDuel markets. `team` is the
// pick's team for h2h/spreads, matched against each runner's own name; `name` is Over / Under / Yes / Draw.
export type FanDuelLegTarget = {
  marketKey: string;
  // FanDuel's alternate-lines market for the same bet. Asked for only when the
  // main market doesn't have the pick's line.
  altMarketKey?: string;
  outcome: { team: FanDuelTeamPick } | { name: "Over" | "Under" | "Yes" | "Draw" };
  player?: string;
  // A team total: whose. The feed puts the team where a prop has its player.
  team?: FanDuelTeamPick;
  point?: number;
  // How far FanDuel's line may sit from the point and still be sent in its
  // place. Absent: the line has to be the pick's own.
  maxLineMove?: number;
  // Which way a line gets easier to win: lower for an Over, higher for an
  // Under or a spread. Breaks a tie between two equally near lines, and says
  // whether an adjusted line is a worse one.
  easier?: "lower" | "higher";
};

// How far FanDuel's line may sit from the pick's and still be sent in its place, by sport and market.
// Beyond it the leg is "Line unavailable" and is not sent.
//   - basketball / football / other leagues' spreads and full-game totals: no cap - the nearest line FanDuel has is
//     sent, flagged with its distance and whether it is better or worse than the pick's
//   - NHL and MLB full-game totals, and EVERY period / half / F5 total or team total: 0.5 (a one-goal
//     move on a hockey period total is a different bet, not a slightly worse line)
//   - NHL puck line and MLB run line: 0 - the pick's exact line or nothing
// A player prop is likewise sent at the nearest line (no cap).
export const MAX_LINE_MOVE_POINTS = Number.POSITIVE_INFINITY;
export const MAX_LINE_MOVE_LOW_SCORING = 0.5;
export const MAX_LINE_MOVE_PUCK_RUN_LINE = 0;
export const MAX_PROP_LINE_MOVE = Number.POSITIVE_INFINITY;

// The pick's price against FanDuel's, as implied probabilities (no vig removed):
//   gap >= MAX_IMPLIED_PROB_GAP        -> "Potentially incorrect market match": not sent. -110 (52%) against -400
//                                         (80%) is 0.28, against -6000 (98%) 0.46. A real line move or a stale price
//                                         is a few points; a gap this wide is a different bet.
//   PRICE_MOVED_WARN_GAP <= gap < MAX  -> sent, with a "price moved a lot" warning on the leg.
export const MAX_IMPLIED_PROB_GAP = 0.25;
export const PRICE_MOVED_WARN_GAP = 0.15;
// A pick with no real price of its own (oddsSource DEFAULTED) has nothing to compare, so instead a spread / total /
// team total that FanDuel prices at this or shorter (-1000 or worse) is blocked: no ordinary line market is that lopsided.
export const NO_ODDS_MIN_FANDUEL_PRICE = -1000;

export function impliedProbability(american: number): number {
  return american < 0 ? -american / (-american + 100) : 100 / (american + 100);
}

const FOOTBALL_SPORT_KEYS = new Set(["americanfootball_nfl", "americanfootball_ncaaf"]);
const NHL_SPORT_KEY = "icehockey_nhl";

// Over/Under player props, by the market parseAnyPlayerProp names. Only keys
// this app has already fetched from the Odds API (NFL_PROP_MARKET_KEYS in
// nfl-prop-odds.ts) - an unknown key fails the whole event request, so an
// unconfirmed one is left unsupported rather than tried.
const FOOTBALL_LINE_PROP_KEYS: Record<string, string> = {
  PASS_YDS: "player_pass_yds",
  RUSH_YDS: "player_rush_yds",
  REC_YDS: "player_reception_yds",
  RECEPTIONS: "player_receptions",
  RUSH_REC_YDS: "player_rush_reception_yds",
  PASS_RUSH_YDS: "player_pass_rush_yds",
  PASS_TDS: "player_pass_tds",
};
// Passing touchdowns is neither yardage nor receptions: exact line only.
const EXACT_LINE_PROP_KEYS = new Set(["player_pass_tds"]);
// Not yet mapped, because no live FanDuel response has carried them: NFL pass
// attempts / pass completions / interceptions / rushing attempts (#360), and NHL
// points / assists. Their keys were accepted by the Odds API on 2026-10-27 but
// FanDuel had nothing posted for them, so they stay "can't be sent yet".
//
// NBA and NHL line props below: each key came back from FanDuel on 2026-10-27
// (NBA: Trail Blazers @ Lakers, all ten; NHL: Sabres @ Sharks), Over/Under with
// the player's full name as the outcome's description and a point.
const NBA_LINE_PROP_KEYS: Record<string, string> = {
  POINTS: "player_points",
  REBOUNDS: "player_rebounds",
  ASSISTS: "player_assists",
  THREES_MADE: "player_threes",
  STEALS: "player_steals",
  BLOCKS: "player_blocks",
  POINTS_REBOUNDS_ASSISTS: "player_points_rebounds_assists",
  POINTS_REBOUNDS: "player_points_rebounds",
  POINTS_ASSISTS: "player_points_assists",
  REBOUNDS_ASSISTS: "player_rebounds_assists",
};
const NHL_LINE_PROP_KEYS: Record<string, string> = {
  SHOTS_ON_GOAL: "player_shots_on_goal",
  SAVES: "player_total_saves",
};
const NBA_SPORT_KEY = "basketball_nba";
const NFL_SPORT_KEY = "americanfootball_nfl";
// Player-prop alternate ladders are the main key plus "_alternate" (the Odds API's
// betting-markets page lists every key mapped above that way; game lines use the
// "alternate_" prefix instead). NCAAF isn't listed there, and an unknown key fails
// the whole event request, so NCAAF props keep only their main market.
const propAltMarketKey = (sportKey: string, marketKey: string): string | undefined =>
  sportKey === NFL_SPORT_KEY || sportKey === NBA_SPORT_KEY || sportKey === NHL_SPORT_KEY ? marketKey + "_alternate" : undefined;
const ANYTIME_TD_KEY = "player_anytime_td";
const ANYTIME_GOAL_KEY = "player_goal_scorer_anytime";
const HOCKEY_THREE_WAY_KEY = "h2h_3_way";

// The game markets FanDuel sells for one period of one league: the suffix the
// Odds API puts on h2h / spreads / totals, which of them also have an
// alternate-lines market, and whether there is a team total. A period missing
// from a league's table isn't sold there (NCAAF has no second half).
//
// Each row is what a live FanDuel-only event call returned on 2026-10-13
// (captures in __fixtures__/), not what the Odds API documents. The exception
// is NBA: only a preseason game was on the board and it carried the three
// main markets alone, so NBA is wired like the NFL and unverified until a
// regular-season response can be captured (first games 2026-10-20). A market
// asked for and not offered costs nothing and comes back as "not found".
type LineMarket = "spreads" | "totals" | "team_totals";
type PeriodMarkets = { suffix: string; alternates: readonly LineMarket[]; teamTotals: boolean };
const ALL_LINES: readonly LineMarket[] = ["spreads", "totals", "team_totals"];
const mainOnly = (suffix: string): PeriodMarkets => ({ suffix, alternates: [], teamTotals: false });
const QUARTERS = {
  FIRST_QUARTER: mainOnly("_q1"),
  SECOND_QUARTER: mainOnly("_q2"),
  THIRD_QUARTER: mainOnly("_q3"),
  FOURTH_QUARTER: mainOnly("_q4"),
};
const NFL_MARKETS: Record<string, PeriodMarkets> = {
  FULL_GAME: { suffix: "", alternates: ALL_LINES, teamTotals: true },
  FIRST_HALF: { suffix: "_h1", alternates: ALL_LINES, teamTotals: true },
  SECOND_HALF: mainOnly("_h2"),
  ...QUARTERS,
};
const PERIOD_MARKETS: Record<string, Record<string, PeriodMarkets>> = {
  americanfootball_nfl: NFL_MARKETS,
  americanfootball_ncaaf: {
    FULL_GAME: { suffix: "", alternates: ALL_LINES, teamTotals: true },
    FIRST_HALF: { suffix: "_h1", alternates: [], teamTotals: true },
    ...QUARTERS,
  },
  icehockey_nhl: {
    FULL_GAME: { suffix: "", alternates: ALL_LINES, teamTotals: true },
    FIRST_PERIOD: { suffix: "_p1", alternates: ["spreads", "totals"], teamTotals: true },
    SECOND_PERIOD: mainOnly("_p2"),
    THIRD_PERIOD: mainOnly("_p3"),
  },
  baseball_mlb: {
    FULL_GAME: { suffix: "", alternates: ["spreads", "totals"], teamTotals: true },
    FIRST_HALF: { suffix: "_1st_5_innings", alternates: ["spreads", "totals"], teamTotals: false },
  },
  basketball_nba: NFL_MARKETS,
  // NCAAB plays two halves, no quarters. The full game is unchanged from
  // OTHER_LEAGUE_MARKETS. FanDuel's Half tab carries 1st Half Moneyline /
  // Spread / Total Points and 1st Half Alternate Spreads (seen on Pacific vs
  // Southern, 2026-12-18); a second-half line only posts at halftime. Not yet
  // pinned by a captured Odds API response: a half market FanDuel doesn't
  // carry for a game comes back "not found" and costs nothing.
  basketball_ncaab: {
    FULL_GAME: { suffix: "", alternates: ["spreads", "totals"], teamTotals: false },
    FIRST_HALF: { suffix: "_h1", alternates: ["spreads", "totals"], teamTotals: false },
    SECOND_HALF: mainOnly("_h2"),
  },
};
// Every other league the feed carries: the full game, with the alternate
// spreads and totals the import already buys (ALT_LINE_MARKET_KEYS).
const OTHER_LEAGUE_MARKETS: Record<string, PeriodMarkets> = {
  FULL_GAME: { suffix: "", alternates: ["spreads", "totals"], teamTotals: false },
};

type TargetResult = { ok: true; target: FanDuelLegTarget } | { ok: false; reason: string; status?: "needs_clarification" | "market_unavailable" | "side_unconfirmed" };
const unsupported = (reason: string): TargetResult => ({ ok: false, reason });
// A supported bet whose team the pick does not settle: a question for the user, never "not supported".
// FanDuel does not sell this bet for the league (a period it has no market for): "Market unavailable", never another market.
const marketUnavailable = (reason: string): TargetResult => ({ ok: false, reason, status: "market_unavailable" });
const needsClarification = (reason: string): TargetResult => ({ ok: false, reason, status: "needs_clarification" });
const sideUnconfirmed = (reason: string): TargetResult => ({ ok: false, reason, status: "side_unconfirmed" });

// The pick's team, by name, for a moneyline / spread / team total. The stored side (Pick.pickedSide) first, read
// against the teams it was recorded on (leg.sideTeams - the pick row's), else the text against the board's game.
// That name is then found in the board's game by identity: exactly one of its two teams, or the leg is not sent.
// "none": nothing says which team (a question for the user). "unconfirmed": a team was named, but the game's two
// teams don't settle it - it matches neither or both.
export function pickTeamOf(leg: FanDuelLegInput, betType: "MONEYLINE" | "SPREAD"): FanDuelTeamPick | "none" | "unconfirmed" {
  const sportKey = leg.sportKey ?? undefined;
  let named: string | null = null;
  if (leg.pickedSide === "HOME" || leg.pickedSide === "AWAY") {
    const recordedOn = leg.sideTeams ?? leg;
    named = leg.pickedSide === "HOME" ? recordedOn.homeTeam : recordedOn.awayTeam;
  } else {
    const side = derivePickSide({ betType, betDetail: leg.betDetail, pickedSide: null }, leg, leg.leagueName);
    if (side) named = side === "HOME" ? leg.homeTeam : leg.awayTeam;
  }
  if (named === null) return "none";
  const isHome = teamNamesMatch(named, leg.homeTeam, sportKey);
  const isAway = teamNamesMatch(named, leg.awayTeam, sportKey);
  if (isHome === isAway) return "unconfirmed";
  return isHome ? { team: leg.homeTeam, opponent: leg.awayTeam } : { team: leg.awayTeam, opponent: leg.homeTeam };
}

export const SIDE_UNCONFIRMED_PICK =
  "Couldn't confirm side on FanDuel — the pick's team isn't exactly one of this game's two teams. Not sent; check the pick's team.";
export const sideUnconfirmedRunner = (team: string) =>
  "Couldn't confirm side on FanDuel — no single FanDuel selection in this market is " + team + ". Not sent; place this leg by hand.";

function playerPropTarget(leg: FanDuelLegInput): TargetResult {
  const text = leg.betDetail ?? "";
  // The import's own subject and stat when it stored them, else the text read
  // for this pick's league (POINTS / ASSISTS are basketball and hockey words
  // both, and only the league says which).
  const stored = leg.playerName && leg.propMarket ? { playerName: leg.playerName, propMarket: leg.propMarket } : null;
  const prop: { playerName: string; propMarket: string } | null = stored ?? parseAnyPlayerProp(text, leg.leagueName);
  if (!prop) return unsupported("Couldn't read this player prop" + (text.trim() ? ": \"" + text.trim() + "\"" : "") + ".");

  if (prop.propMarket === "TD") {
    if (!FOOTBALL_SPORT_KEYS.has(leg.sportKey ?? "") || !isAnytimeTdPick(text)) {
      return unsupported(marketNotSupported(leg.leagueName, "only anytime-touchdown scorer props"));
    }
    return { ok: true, target: { marketKey: ANYTIME_TD_KEY, outcome: { name: "Yes" }, player: prop.playerName } };
  }
  if (prop.propMarket === "ANYTIME_GOAL" && leg.sportKey === NHL_SPORT_KEY) {
    return { ok: true, target: { marketKey: ANYTIME_GOAL_KEY, outcome: { name: "Yes" }, player: prop.playerName } };
  }

  const sportKey = leg.sportKey ?? "";
  const marketKey = FOOTBALL_SPORT_KEYS.has(sportKey)
    ? FOOTBALL_LINE_PROP_KEYS[prop.propMarket]
    : sportKey === NBA_SPORT_KEY
      ? NBA_LINE_PROP_KEYS[prop.propMarket]
      : sportKey === NHL_SPORT_KEY
        ? NHL_LINE_PROP_KEYS[prop.propMarket]
        : undefined;
  if (!marketKey) return unsupported(marketNotSupported(leg.leagueName, propMarketLabel(prop.propMarket) + " props"));
  // The side is only ever in the text; the line is the pick's own when the row
  // has one (props normally don't), else the text's. Two that disagree are not a bet to guess.
  const lineInfo = parsePlayerPropLine(text);
  if (!lineInfo) return unsupported("This prop has no Over/Under line to match.");
  if (leg.line !== null && leg.line !== lineInfo.line) return unsupported("This prop's saved line and its text disagree.");
  const over = lineInfo.direction === "OVER";
  const altMarketKey = propAltMarketKey(sportKey, marketKey);
  return {
    ok: true,
    target: {
      marketKey,
      ...(altMarketKey ? { altMarketKey } : {}),
      outcome: { name: over ? "Over" : "Under" },
      player: prop.playerName,
      point: lineInfo.line,
      ...(EXACT_LINE_PROP_KEYS.has(marketKey) ? {} : { maxLineMove: MAX_PROP_LINE_MOVE, easier: over ? "lower" : "higher" }),
    },
  };
}

// A spread / total / team total: its main market for the period, the
// alternate-lines market when FanDuel has one there, and the line rules.
// The most FanDuel's line may move from the pick's, for this league's market in this period (see the constants).
export function lineMoveCap(sportKey: string, market: LineMarket, periodSuffix: string): number {
  const lowScoring = sportKey === NHL_SPORT_KEY || sportKey === "baseball_mlb";
  if (market === "spreads") return lowScoring ? MAX_LINE_MOVE_PUCK_RUN_LINE : MAX_LINE_MOVE_POINTS;
  return lowScoring || periodSuffix !== "" ? MAX_LINE_MOVE_LOW_SCORING : MAX_LINE_MOVE_POINTS;
}

function lineTarget(
  sportKey: string,
  market: LineMarket,
  period: PeriodMarkets,
  rest: Pick<FanDuelLegTarget, "outcome" | "team"> & { point: number; easier: "lower" | "higher" }
): TargetResult {
  return {
    ok: true,
    target: {
      marketKey: market + period.suffix,
      ...(period.alternates.includes(market) ? { altMarketKey: "alternate_" + market + period.suffix } : {}),
      ...rest,
      maxLineMove: lineMoveCap(sportKey, market, period.suffix),
    },
  };
}

// The market and outcome a leg names, or why it can't be sent. Moneyline /
// spread / total / team total in every period FanDuel sells for the league
// (PERIOD_MARKETS), the hockey 3-way moneyline, plus the player props above.
export function fanDuelLegTarget(leg: FanDuelLegInput): TargetResult {
  if (!leg.sportKey) return unsupported(leg.leagueName + " isn't available to send.");

  if (leg.betType === "PLAYER_PROP") {
    if (leg.period !== "FULL_GAME") return unsupported(marketNotSupported(leg.leagueName, "only full-game player props"));
    return playerPropTarget(leg);
  }

  // Team totals have no side of their own (derivePickSide answers only for a
  // moneyline or spread), so the team is read the way a moneyline's is.
  const teamOf = (betType: "MONEYLINE" | "SPREAD") => pickTeamOf({ ...leg, pickedSide: leg.betType === betType ? leg.pickedSide : null }, betType);
  const sideProblem = (t: "none" | "unconfirmed") =>
    t === "none" ? needsClarification(sideNeedsClarification(leg.awayTeam, leg.homeTeam)) : sideUnconfirmed(SIDE_UNCONFIRMED_PICK);

  if (leg.period === "REGULATION") {
    if (leg.sportKey !== NHL_SPORT_KEY || leg.betType !== "MONEYLINE") return unsupported(marketNotSupported(leg.leagueName, "only the moneyline in regulation"));
    if (threeWayWording(leg.betDetail) === "DRAW") return { ok: true, target: { marketKey: HOCKEY_THREE_WAY_KEY, outcome: { name: "Draw" } } };
    const team = teamOf("MONEYLINE");
    if (typeof team === "string") return sideProblem(team);
    return { ok: true, target: { marketKey: HOCKEY_THREE_WAY_KEY, outcome: { team } } };
  }

  const period = (PERIOD_MARKETS[leg.sportKey] ?? OTHER_LEAGUE_MARKETS)[leg.period];
  if (!period) return marketUnavailable(marketNotOffered("no " + leg.period.toLowerCase().replace(/_/g, " ") + " bets for " + leg.leagueName));

  if (leg.betType === "MONEYLINE" || leg.betType === "SPREAD") {
    const team = teamOf(leg.betType);
    if (typeof team === "string") return sideProblem(team);
    if (leg.betType === "MONEYLINE") return { ok: true, target: { marketKey: "h2h" + period.suffix, outcome: { team } } };
    // Signed for the pick's own team, and compared with that team's runner's own point: the sign follows the team.
    const point = leg.line ?? extractLine("SPREAD", leg.betDetail ?? "");
    if (point === null) return unsupported("This spread has no line to match.");
    return lineTarget(leg.sportKey, "spreads", period, { outcome: { team }, point, easier: "higher" });
  }

  if (leg.betType === "TOTAL" || leg.betType === "TEAM_TOTAL") {
    const teamTotal = leg.betType === "TEAM_TOTAL";
    if (teamTotal && !period.teamTotals) return marketUnavailable(marketNotOffered("no team totals for " + leg.leagueName + " " + leg.period.toLowerCase().replace(/_/g, " ")));
    const teamRead = teamTotal ? teamOf("MONEYLINE") : null;
    if (typeof teamRead === "string") return sideProblem(teamRead);
    const team = teamRead;
    const side = totalSideFromText(leg.betDetail);
    if (!side) return unsupported("Couldn't tell if this total is Over or Under.");
    const point = leg.line ?? extractLine(leg.betType, leg.betDetail ?? "");
    if (point === null) return unsupported("This total has no line to match.");
    const over = side === "OVER";
    return lineTarget(leg.sportKey, teamTotal ? "team_totals" : "totals", period, {
      outcome: { name: over ? "Over" : "Under" },
      ...(team ? { team } : {}),
      point,
      easier: over ? "lower" : "higher",
    });
  }

  return unsupported(marketNotSupported(leg.leagueName, "the " + leg.betType.toLowerCase().replace(/_/g, " ") + " bet type"));
}

// ---------------------------------------------------------------------
// The outcome matcher
// ---------------------------------------------------------------------

// The Odds API's FanDuel bookmaker, as returned with includeSids/includeLinks.
// The outcome's sid is FanDuel's selectionId. The market's own sid comes back
// null (verified live 2026-10-12), so the marketId is read from the outcome's
// betslip link, which carries both.
export type FanDuelOutcome = {
  name: string;
  description?: string;
  price: number;
  point?: number;
  sid?: string | null;
  link?: string | null;
};
export type FanDuelMarket = { key: string; sid?: string | null; outcomes: FanDuelOutcome[] };

const MARKET_ID = /^\d+(\.\d+)?$/;
const SELECTION_ID = /^\d+$/;

// The ids in an outcome's own betslip link - only from a fanduel.com
// addToBetslip link, and only as ids (never the link itself).
function idsFromLink(link: string | null | undefined): Partial<FanDuelSelection> {
  if (!link) return {};
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return {};
  }
  const onFanDuel = url.protocol === "https:" && (url.hostname === "fanduel.com" || url.hostname.endsWith(".fanduel.com"));
  if (!onFanDuel || !/\/addToBetslip$/i.test(url.pathname)) return {};
  return { marketId: url.searchParams.get("marketId") ?? undefined, selectionId: url.searchParams.get("selectionId") ?? undefined };
}

// null when the feed gave no usable ids for this outcome, or gave two that
// disagree (its sid and its link's selectionId).
function selectionOf(market: FanDuelMarket, outcome: FanDuelOutcome): FanDuelSelection | null {
  const fromLink = idsFromLink(outcome.link);
  if (outcome.sid && fromLink.selectionId && outcome.sid !== fromLink.selectionId) return null;
  const marketId = market.sid ?? fromLink.marketId;
  const selectionId = outcome.sid ?? fromLink.selectionId;
  if (!marketId || !selectionId || !MARKET_ID.test(marketId) || !SELECTION_ID.test(selectionId)) return null;
  return { marketId, selectionId };
}

// marketKeys in preference order: the main market, then its alternate-lines
// market. `description` is what the feed puts beside the outcome's name - a
// prop's player, a team total's team.
export type FanDuelMatchQuery = {
  marketKeys: string[];
  outcomeName: string;
  description?: string;
  // A player prop's subject, as the pick spells it: resolved to the one name
  // FanDuel has for that player in these markets (fanduel-player-match.ts), so
  // "Sabonis" finds "Domantas Sabonis". Used in place of `description`.
  player?: { name: string; sportKey?: string };
  // A team-sided bet: the runner (the outcome's name) - for a team total, the outcome's description - is found by
  // resolving each one FanDuel lists to a team (teamNamesMatch, sport-scoped). Exactly one listed name may be the
  // pick's team and not its opponent; otherwise nothing is matched ("side_unconfirmed"). Used in place of
  // outcomeName / description. Never a position, never the first runner.
  teamOutcome?: FanDuelTeamPick & { sportKey?: string };
  teamDescription?: FanDuelTeamPick & { sportKey?: string };
  point?: number;
  maxLineMove?: number;
  easier?: "lower" | "higher";
};

// The one name in `names` that is the pick's team and not its opponent, or null (none, or more than one).
export function resolveRunnerTeam(names: string[], pick: FanDuelTeamPick & { sportKey?: string }): string | null {
  const distinct = Array.from(new Set(names.filter((n) => n.trim() !== "")));
  const hits = distinct.filter((n) => teamNamesMatch(n, pick.team, pick.sportKey) && !teamNamesMatch(n, pick.opponent, pick.sportKey));
  return hits.length === 1 ? hits[0] : null;
}

// The outcome actually chosen, as FanDuel listed it.
export type FanDuelChosenOutcome = { name: string; description: string | null; marketKey: string; point: number | null };

export type FanDuelMatch =
  | { status: "matched"; selection: FanDuelSelection; price: number; outcome: FanDuelChosenOutcome }
  | { status: "adjusted"; selection: FanDuelSelection; price: number; fanDuelLine: number; worse: boolean; quality: FanDuelLineQuality; outcome: FanDuelChosenOutcome }
  | { status: "not_found" | "ambiguous" | "market_unavailable" | "line_unavailable" | "side_unconfirmed"; reason: string };

const AMBIGUOUS = "More than one FanDuel selection fits this pick.";
// American odds: the larger number always pays more. Ties by ids, so the choice never depends on feed order.
const bestPriceFirst = (a: { price: number; selection: FanDuelSelection }, b: { price: number; selection: FanDuelSelection }) =>
  b.price - a.price || (a.selection.marketId + "|" + a.selection.selectionId).localeCompare(b.selection.marketId + "|" + b.selection.selectionId);

// Exactly one outcome, or none: the market, the outcome's name and the player
// or team (case and punctuation aside - never a near-miss) all have to be the
// pick's own, so the other side of a bet is never looked at. So does the line,
// unless the query allows a move (maxLineMove) and none of the markets has the
// pick's line: then the nearest line within that move is the match, as
// "adjusted". Two lines equally near (a pick at 6 between 5.5 and 6.5) go to
// the easier one - `easier` - and with no `easier` to nothing.
//
// An alternate-lines market repeats the main line under ids and a price of its
// own (verified live 2026-10-13), so at any one line the selection comes from
// the first of marketKeys that has it.
export function matchFanDuelOutcome(query: FanDuelMatchQuery, markets: FanDuelMarket[]): FanDuelMatch {
  if (!markets.some((m) => query.marketKeys.includes(m.key))) {
    return { status: "market_unavailable", reason: marketNotOffered("no " + marketLabel(query.marketKeys[0]) + " market for this game right now") };
  }

  const inQuery = markets.filter((m) => query.marketKeys.includes(m.key));
  let outcomeName = query.outcomeName;
  if (query.teamOutcome) {
    const runner = resolveRunnerTeam(inQuery.flatMap((m) => m.outcomes.map((o) => o.name)), query.teamOutcome);
    if (runner === null) return { status: "side_unconfirmed", reason: sideUnconfirmedRunner(query.teamOutcome.team) };
    outcomeName = runner;
  }
  let description = query.description === undefined ? null : normalizeName(query.description);
  if (query.teamDescription) {
    const named = resolveRunnerTeam(inQuery.flatMap((m) => m.outcomes.map((o) => o.description ?? "")), query.teamDescription);
    if (named === null) return { status: "side_unconfirmed", reason: sideUnconfirmedRunner(query.teamDescription.team) };
    description = normalizeName(named);
  }
  if (query.player) {
    const names = markets.flatMap((m) => m.outcomes.map((o) => o.description ?? "")).filter((n) => n !== "");
    const player = resolveFanDuelPlayer(query.player.name, query.player.sportKey, names);
    if (player.status === "ambiguous") {
      return { status: "ambiguous", reason: playersAmbiguous(query.player.name, player.names) };
    }
    description = normalizeName(player.status === "found" ? player.name : query.player.name);
    // Nobody by that name has a line in this market: say whose line is missing.
    const hasLine = markets.some((m) => query.marketKeys.includes(m.key) && m.outcomes.some((o) => normalizeName(o.description ?? "") === description));
    if (!hasLine) {
      const what = marketLabel(query.marketKeys[0]);
      return {
        status: player.status === "found" ? "market_unavailable" : "not_found",
        reason: player.status === "found" ? marketNotOffered("FanDuel has no " + what + " line for " + player.name) : playerNotMatched(query.player.name, what),
      };
    }
  }
  type Found = { selection: FanDuelSelection; price: number; outcome: FanDuelChosenOutcome };
  // By line (null for a bet with no line), from the best-ranked market there.
  const byLine = new Map<number | null, { rank: number; found: Map<string, Found> }>();
  let withoutIds = 0;
  query.marketKeys.forEach((key, rank) => {
    for (const market of markets) {
      if (market.key !== key) continue;
      for (const outcome of market.outcomes) {
        if (outcome.name !== outcomeName) continue;
        if (description !== null && normalizeName(outcome.description ?? "") !== description) continue;
        if (query.point !== undefined && typeof outcome.point !== "number") continue;
        const line = query.point === undefined ? null : outcome.point!;
        const selection = selectionOf(market, outcome);
        if (!selection) {
          if (line === (query.point ?? null)) withoutIds++;
          continue;
        }
        let at = byLine.get(line);
        if (at && at.rank < rank) continue;
        if (!at) byLine.set(line, (at = { rank, found: new Map() }));
        at.found.set(selection.marketId + "|" + selection.selectionId, {
          selection,
          price: outcome.price,
          outcome: { name: outcome.name, description: outcome.description ?? null, marketKey: market.key, point: typeof outcome.point === "number" ? outcome.point : null },
        });
      }
    }
  });

  // A player prop's selections at one line, from one market rank, are the same bet: the player, Over/Under and line
  // all match. FanDuel can list that bet in more than one of its markets (an alternate ladder beside a milestone
  // one); the best price is sent, never "Ambiguous". The main market already won any line it has (rank above).
  // A team-sided or game bet with two selections at one line is still ambiguous.
  const single = (found: Found[]): Found | null =>
    found.length === 1 ? found[0] : found.length > 1 && query.player ? [...found].sort(bestPriceFirst)[0] : null;
  const exactAll = Array.from(byLine.get(query.point ?? null)?.found.values() ?? []);
  const exact = single(exactAll);
  if (exactAll.length > 0 && !exact) return { status: "ambiguous", reason: AMBIGUOUS };
  if (exact) return { status: "matched", ...exact };
  if (withoutIds > 0) return { status: "not_found", reason: "FanDuel has this bet, but no betslip link for it." };
  if (query.point === undefined) return { status: "market_unavailable", reason: marketNotOffered("this " + marketLabel(query.marketKeys[0]) + " selection isn't posted right now") };
  // Nothing at any line for this selection: the market is there, this side of it is not.
  // (A player or team that has no line at all is a name that matched nothing, not a missing market.)
  if (byLine.size === 0 && description !== null) {
    // A prop whose player FanDuel lists only on the other side: its alternate ladders are Over-only ("4+ rebounds",
    // verified live 2026-11-30), so an Under that isn't on the main market has no selection anywhere.
    const other = outcomeName === "Over" ? "Under" : outcomeName === "Under" ? "Over" : null;
    const otherSide =
      query.player !== undefined &&
      other !== null &&
      markets.some((m) => query.marketKeys.includes(m.key) && m.outcomes.some((o) => o.name === other && normalizeName(o.description ?? "") === description));
    if (otherSide) return { status: "not_found", reason: propSideNotOffered(query.player!.name, outcomeName, other!) };
    return { status: "not_found", reason: "FanDuel isn't offering this exact line right now." };
  }
  if (byLine.size === 0) return { status: "market_unavailable", reason: marketNotOffered("this " + marketLabel(query.marketKeys[0]) + " selection isn't posted right now") };
  // No move allowed (a puck / run line) or not asked yet: the pick's own line or nothing.
  if (query.maxLineMove === undefined || query.maxLineMove === 0) {
    return { status: "line_unavailable", reason: lineUnavailable("FanDuel isn't offering this exact line right now") };
  }

  const pickLine = query.point;
  const move = (line: number) => Math.abs(line - pickLine);
  const easierFirst = (x: number, y: number) => (query.easier === "lower" ? x - y : y - x);
  const lines = (Array.from(byLine.keys()) as number[]).sort((x, y) => move(x) - move(y) || easierFirst(x, y));
  const nearest = lines[0];
  // 1e-9: 10% of a .5 line is not an exact binary fraction.
  if (move(nearest) > query.maxLineMove + 1e-9) {
    const overUnder = query.outcomeName === "Over" || query.outcomeName === "Under";
    const shown = overUnder ? query.outcomeName + " " + nearest : (query.marketKeys[0].startsWith("spreads") && nearest > 0 ? "+" : "") + nearest;
    const cap = Math.round(query.maxLineMove * 100) / 100;
    return { status: "line_unavailable", reason: lineUnavailable("FanDuel's closest line is " + shown + ", more than " + cap + " away from your pick") };
  }
  const atNearest = single(Array.from(byLine.get(nearest)!.found.values()));
  const tied = lines.length > 1 && move(lines[1]) === move(nearest);
  if (!atNearest || (tied && !query.easier)) return { status: "ambiguous", reason: AMBIGUOUS };
  const quality = lineQuality(pickLine, nearest, query.easier);
  return { status: "adjusted", ...atNearest, fanDuelLine: nearest, worse: quality === "worse", quality };
}

// ---------------------------------------------------------------------
// Legs -> link
// ---------------------------------------------------------------------

// sportKey is the Odds API key the event is listed under - the league's own,
// or its preseason key ("basketball_nba_preseason"). The event's markets can
// only be asked for under that same key.
export type FanDuelEvent = { id: string; sportKey: string; homeTeam: string; awayTeam: string; commenceTime: string };

// Both return null when the feed couldn't be read, and both take the Odds API
// key to ask under (an event's own sportKey for its markets). getEvents is the
// free event listing; getEventMarkets is the metered call (one credit per market
// returned): once per event for the main markets its legs need, and once more
// for the alternate-lines markets of just the legs that missed there.
export type FanDuelDeps = {
  now: Date;
  getEvents: (sportKey: string) => Promise<FanDuelEvent[] | null>;
  getEventMarkets: (sportKey: string, eventId: string, marketKeys: string[]) => Promise<FanDuelMarket[] | null>;
  // Optional: true when the null for that listing (no eventId) or event came from a call that timed out, so its
  // legs say "took too long" and not "couldn't reach".
  timedOut?: (sportKey: string, eventId?: string) => boolean;
  // Optional: true when that null came from the Odds API's own rate limit (a 429 that its one paced retry didn't
  // clear), so its legs say the feed is busy - a re-tap in a few seconds will go through - and not "couldn't reach".
  rateLimited?: (sportKey: string, eventId?: string) => boolean;
};

// How far a leg's kickoff may sit from the feed's own for the same two teams.
// The sources round differently: Kings @ Blackhawks was 7:00 on the board and
// 7:11 in the Odds API, one minute past the 10 this used to allow. Wide enough
// for that and for the feed moving a start; still short of the hours between
// the two games of a doubleheader.
export const EVENT_TIME_WINDOW_MS = 2 * 60 * 60 * 1000;

const FEED_DOWN = "Couldn't reach FanDuel's odds right now - try again.";
const FEED_SLOW = "FanDuel's odds took too long to answer for this game - try again.";
const FEED_BUSY = "FanDuel's odds feed is busy right now - wait a few seconds and try again.";
const feedProblem = (deps: FanDuelDeps, sportKey: string, eventId?: string) =>
  deps.rateLimited?.(sportKey, eventId) ? FEED_BUSY : deps.timedOut?.(sportKey, eventId) ? FEED_SLOW : FEED_DOWN;

type EventMatch = { event: FanDuelEvent } | { status: "not_found" | "ambiguous"; reason: string };

// "7:11 PM ET", with the day ("Oct 28, ") only when it isn't the other time's day.
const etDay = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
function clockET(ms: number, otherMs: number): string {
  if (!Number.isFinite(ms)) return "an unknown time";
  const time = new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const day = Number.isFinite(otherMs) && etDay(ms) !== etDay(otherMs) ? etDay(ms) + ", " : "";
  return day + time + " ET";
}

// The leg's game is the feed's event for the same two teams that starts within
// EVENT_TIME_WINDOW_MS of the leg's kickoff. Two such events (a doubleheader)
// are ambiguous: a leg carries no game number to choose between them. The same
// two teams only outside the window is some other game, and the reason says when
// FanDuel has it. A game under way is matched like any other: the listing
// carries in-play events, and their markets are read at send time.
function eventForLeg(leg: FanDuelLegInput, events: FanDuelEvent[]): EventMatch {
  const start = new Date(leg.gameTime).getTime();
  // Either orientation: a leg's side is a team name (pickTeamOf), never a home/away position, so a listing with home
  // and away the other way round (a neutral site) is the same game.
  const sk = leg.sportKey ?? undefined;
  const sameTeams = events.filter(
    (e) =>
      (teamNamesMatch(e.homeTeam, leg.homeTeam, sk) && teamNamesMatch(e.awayTeam, leg.awayTeam, sk)) ||
      (teamNamesMatch(e.homeTeam, leg.awayTeam, sk) && teamNamesMatch(e.awayTeam, leg.homeTeam, sk))
  );
  const gap = (e: FanDuelEvent) => Math.abs(new Date(e.commenceTime).getTime() - start);
  const candidates = sameTeams.filter((e) => gap(e) <= EVENT_TIME_WINDOW_MS);
  if (candidates.length === 0) {
    if (sameTeams.length === 0) return { status: "not_found", reason: gameNotOnFanDuel(leg.awayTeam, leg.homeTeam) };
    const nearest = new Date([...sameTeams].sort((x, y) => gap(x) - gap(y))[0].commenceTime).getTime();
    return { status: "not_found", reason: gameTimeMismatch(clockET(nearest, start), clockET(start, nearest)) };
  }
  if (candidates.length > 1) return { status: "ambiguous", reason: twoGamesFound(candidates.map((e) => clockET(new Date(e.commenceTime).getTime(), start))) };
  return { event: candidates[0] };
}

// One league's events across every Odds API key it is listed under right now,
// each event once (by id; the league's own key first). null when the league's
// own listing couldn't be read; `incomplete` when only a preseason one couldn't.
async function leagueEvents(sportKey: string, deps: FanDuelDeps): Promise<{ events: FanDuelEvent[]; incomplete: boolean } | null> {
  const [own, ...preseason] = await Promise.all(oddsApiRequestKeys(sportKey, deps.now).map((key) => deps.getEvents(key)));
  if (!own) return null;
  const byId = new Map<string, FanDuelEvent>();
  for (const event of [own, ...preseason].flatMap((events) => events ?? [])) {
    if (!byId.has(event.id)) byId.set(event.id, event);
  }
  return { events: Array.from(byId.values()), incomplete: preseason.some((events) => events === null) };
}

const PRICE_GATED_BETS = new Set(["SPREAD", "TOTAL", "TEAM_TOTAL"]);

// ---------------------------------------------------------------------
// The final check before sending: is the stored game believable?
// ---------------------------------------------------------------------
// A pick imported onto the wrong game (a school's basketball pick stored on its
// football game four days out) still names a real FanDuel market, and every
// later step would happily send it. These checks look only at the stored game,
// block that one leg as "Needs clarification", and never switch it to another game.

// The day a send belongs to: America/Chicago, the same calendar the slate uses.
export const SLATE_TIME_ZONE = "America/Chicago";
export function slateDateKey(at: Date | string | number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SLATE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}
const slateDay = (at: string) =>
  new Date(at).toLocaleDateString("en-US", { timeZone: SLATE_TIME_ZONE, weekday: "short", month: "short", day: "numeric" });

const LINE_BETS = new Set(["SPREAD", "TOTAL", "TEAM_TOTAL"]);
const BET_WORDS: Record<string, string> = { SPREAD: "a spread", TOTAL: "a total", TEAM_TOTAL: "a team total" };

// Checks 1 and 2, which need no feed: the stored league is in season (isSportInSeason; a league with no season
// window configured is not judged), and the stored line is one that league posts (the import's own
// ambiguous-line-plausibility bounds; a league with no bound there passes). The sentence to block with, or null.
export function storedGameProblem(leg: FanDuelLegInput, now: Date): string | null {
  if (!leg.sportKey) return null;
  if (SPORT_SEASON_CONFIG[leg.sportKey] && !isSportInSeason(leg.sportKey, now)) return storedLeagueOutOfSeason(leg.leagueName);
  if (!LINE_BETS.has(leg.betType)) return null;
  const betType = leg.betType as "SPREAD" | "TOTAL" | "TEAM_TOTAL";
  const line = leg.line ?? extractLine(betType, leg.betDetail ?? "");
  if (line === null) return null;
  const self = [{ label: leg.leagueName, sport: leg.leagueName, nickname: "" }];
  const plausible = filterPlausibleCandidates(self, betType, line, leg.period !== "FULL_GAME");
  return plausible.length === 0 ? storedLineImplausible(leg.leagueName, BET_WORDS[leg.betType], line) : null;
}

// A full-game total outside the import's bounds can still be a real alternate total (NHL Over 3.5 / Under 9.5 sit on
// FanDuel's alt ladder). Such a leg is not blocked up front: it is sent only if FanDuel lists that exact line for the
// event, never moved to a nearer one; otherwise it keeps check 2's question. Out-of-season legs never get this far.
function ladderCanSettle(leg: FanDuelLegInput, now: Date): boolean {
  if (leg.betType !== "TOTAL" || leg.period !== "FULL_GAME" || !leg.sportKey) return false;
  return !(SPORT_SEASON_CONFIG[leg.sportKey] && !isSportInSeason(leg.sportKey, now));
}

const NCAAF_KEY = "americanfootball_ncaaf";
const NCAAB_KEY = "basketball_ncaab";
const LEAGUE_LABEL: Record<string, string> = { [NCAAF_KEY]: "NCAAF", [NCAAB_KEY]: "NCAAB" };

// The other leagues a stored team's name is also a team in. Only a college school does that - one name, a football
// and a basketball team - so only NCAAF <-> NCAAB answers. Pro teams that share a nickname ("Panthers") never share
// the whole name. A basketball-only school has no football team to confuse it with.
export function otherLeaguesForTeam(teamName: string, sportKey: string): string[] {
  if (sportKey !== NCAAF_KEY && sportKey !== NCAAB_KEY) return [];
  const school = NCAAB_D1_TEAMS.find((t) => teamNamesMatch(t.name, teamName, NCAAB_KEY) || teamNamesMatch(t.name, teamName, NCAAF_KEY));
  if (!school) return [];
  if (sportKey === NCAAF_KEY) return [NCAAB_KEY];
  return school.football ? [NCAAF_KEY] : [];
}

// The stored team(s) the pick is on: its side when the pick settles one, else both.
// By team identity (pickTeamOf), never by the board game's home/away position.
function pickTeams(leg: FanDuelLegInput): string[] {
  const sideBet = leg.betType === "TEAM_TOTAL" ? "MONEYLINE" : leg.betType;
  if (sideBet !== "MONEYLINE" && sideBet !== "SPREAD") return [leg.homeTeam, leg.awayTeam];
  const team = pickTeamOf(leg, sideBet);
  return typeof team === "string" ? [leg.homeTeam, leg.awayTeam] : [team.team];
}

// Check 3's question for one leg: which other in-season leagues to look in, or none. Only a leg with NO resolved game
// asks at all. One the board has a game for (onBoard: its sport and event are settled) is trusted and matched within
// its own sport, whatever else the school plays (Kentucky +3 on NCAAF Louisville @ Kentucky, Sat, is never asked
// about NCAAB Wichita St @ Kentucky, Fri). A same-day leg needs no listing beyond its own league's either.
function slateCheckLeagues(leg: FanDuelLegInput, slate: string, now: Date): string[] {
  if (!leg.sportKey || leg.onBoard || slateDateKey(leg.gameTime) === slate) return [];
  const keys = new Set(pickTeams(leg).flatMap((t) => otherLeaguesForTeam(t, leg.sportKey!)));
  return Array.from(keys).filter((k) => isSportInSeason(k, now));
}

// Check 3's answer: the other league's games on the slate date with a team named like the pick's. Every one is
// named; none is chosen.
function sameNameGamesToday(leg: FanDuelLegInput, otherKey: string, events: FanDuelEvent[], slate: string): FanDuelEvent[] {
  const teams = pickTeams(leg);
  return events.filter(
    (e) => slateDateKey(e.commenceTime) === slate && teams.some((t) => teamNamesMatch(e.homeTeam, t, otherKey) || teamNamesMatch(e.awayTeam, t, otherKey))
  );
}

const gameWords = (league: string, game: { awayTeam: string; homeTeam: string; commenceTime: string }) =>
  league + ": " + game.awayTeam + " @ " + game.homeTeam + ", " + slateDay(game.commenceTime);

// Whether FanDuel's price for the selection is believable for this pick: the sentence to block with, or a warning to
// send with, or neither.
export function checkPrice(
  leg: FanDuelLegInput,
  target: FanDuelLegTarget,
  fanDuelPrice: number,
  fanDuelLine: number | undefined,
  live = false
): { blocked: string | null; warning: string | null } {
  const outcome = "name" in target.outcome ? target.outcome.name + " " : "";
  const what = marketLabel(target.marketKey) + (fanDuelLine === undefined ? "" : " " + outcome + fanDuelLine);
  const pickHasPrice = leg.oddsSource !== "DEFAULTED" && Number.isFinite(leg.odds) && leg.odds !== 0;
  if (!pickHasPrice) {
    // Nothing to compare: only a price no ordinary line market carries is stopped.
    if (PRICE_GATED_BETS.has(leg.betType) && fanDuelPrice <= NO_ODDS_MIN_FANDUEL_PRICE) {
      // A game under way legitimately reprices, so a live leg is warned, never blocked, on price.
      return live ? { blocked: null, warning: priceMovedWarning(null, fanDuelPrice) } : { blocked: priceMismatch(what, null, fanDuelPrice), warning: null };
    }
    return { blocked: null, warning: null };
  }
  const gap = Math.abs(impliedProbability(leg.odds) - impliedProbability(fanDuelPrice));
  if (gap >= MAX_IMPLIED_PROB_GAP && !live) return { blocked: priceMismatch(what, leg.odds, fanDuelPrice), warning: null };
  if (gap >= PRICE_MOVED_WARN_GAP) return { blocked: null, warning: priceMovedWarning(leg.odds, fanDuelPrice) };
  return { blocked: null, warning: null };
}

export async function buildFanDuelLink(legs: FanDuelLegInput[], deps: FanDuelDeps): Promise<FanDuelLinkResponse> {
  const results = new Map<string, FanDuelLegResult>();
  const settle = (
    leg: FanDuelLegInput,
    status: FanDuelLegStatus,
    reason: string | null,
    fanDuelOdds: number | null = null,
    sentLine: FanDuelSentLine | null = null,
    warning: string | null = null,
    shown: Pick<FanDuelLegResult, "fanDuelSelection" | "sideCheck"> = {}
  ) =>
    results.set(leg.pickId, {
      pickId: leg.pickId,
      status,
      reason,
      pickOdds: leg.odds,
      fanDuelOdds,
      sentLine,
      warning,
      fanDuelSelection: shown.fanDuelSelection ?? null,
      sideCheck: shown.sideCheck ?? null,
    });

  // 1. Games that are over and unsupported markets never reach the feed. A live
  // game's leg goes on like any other: its ids and line are read from FanDuel
  // now, so a line that moved in play is sent as "adjusted" or says why not.
  const pending: { leg: FanDuelLegInput; target: FanDuelLegTarget }[] = [];
  // Legs whose full-game total is outside the bounds: sent only on FanDuel's exact line, else this question.
  const exactLadderOnly = new Map<string, string>();
  for (const leg of legs) {
    if (isGameOver(leg, deps.now) || (!leg.onBoard && hasKickedOff(leg.gameTime, deps.now))) {
      settle(leg, "over", leg.onBoard ? "Game is over." : "Game is over or no longer on the board.");
      continue;
    }
    // Final check, part 1: the stored league and line (no feed needed). Blocks this leg only. A live leg goes
    // through it too - only its price gap is relaxed (checkPrice).
    const storedProblem = storedGameProblem(leg, deps.now);
    if (storedProblem) {
      if (!ladderCanSettle(leg, deps.now)) {
        settle(leg, "needs_clarification", storedProblem);
        continue;
      }
      exactLadderOnly.set(leg.pickId, storedProblem);
    }
    const target = fanDuelLegTarget(leg);
    if (!target.ok) {
      const ladderQuestion = exactLadderOnly.get(leg.pickId);
      if (ladderQuestion) settle(leg, "needs_clarification", ladderQuestion);
      else settle(leg, target.status ?? "unsupported", target.reason);
      continue;
    }
    pending.push({ leg, target: target.target });
  }

  // 2. Each leg's event, from one listing per league - plus the league's
  // preseason listing while oddsApiRequestKeys says there is one, the same
  // keys the board's own odds are read from (fetchMergedOddsListing).
  // Final check, part 3 (slate): a leg whose stored game is not on today's slate, on a school that also plays
  // another in-season sport, needs that sport's free /events listing too. Asked for in this same batch, once per
  // league per send - and not at all when every leg is on today's slate or no name is shared.
  const slate = slateDateKey(deps.now);
  const slateLeagues = new Map(pending.map((p) => [p.leg.pickId, slateCheckLeagues(p.leg, slate, deps.now)] as const));
  const sportKeys = Array.from(new Set([...pending.map((p) => p.leg.sportKey!), ...Array.from(slateLeagues.values()).flat()]));
  const listings = new Map(await Promise.all(sportKeys.map(async (key) => [key, await leagueEvents(key, deps)] as const)));
  type Wanted = { leg: FanDuelLegInput; target: FanDuelLegTarget; event: FanDuelEvent };
  const byEvent = new Map<string, Wanted[]>();
  for (const { leg, target } of pending) {
    const otherKeys = slateLeagues.get(leg.pickId) ?? [];
    const unreadKey = otherKeys.find((k) => !listings.get(k));
    if (unreadKey !== undefined) {
      // Can't rule the other game out: not sent, and not called a mismatch either.
      settle(leg, "error", feedProblem(deps, unreadKey));
      continue;
    }
    const others = otherKeys.flatMap((k) => sameNameGamesToday(leg, k, listings.get(k)!.events, slate).map((e) => gameWords(LEAGUE_LABEL[k] ?? k, e)));
    if (others.length > 0) {
      // Never switched to the other game, and never settled by which game's price looks closer.
      settle(leg, "needs_clarification", sameNameOtherSport(gameWords(leg.leagueName, { ...leg, commenceTime: leg.gameTime }), others));
      continue;
    }
    const listing = listings.get(leg.sportKey!);
    if (!listing) {
      settle(leg, "error", feedProblem(deps, leg.sportKey!));
      continue;
    }
    const match = eventForLeg(leg, listing.events);
    if (!("event" in match)) {
      // Not in the listings that were read is not "not on FanDuel" while the
      // preseason listing is unread.
      if (match.status === "not_found" && listing.incomplete) settle(leg, "error", FEED_DOWN);
      else if (exactLadderOnly.has(leg.pickId)) settle(leg, "needs_clarification", exactLadderOnly.get(leg.pickId)!);
      else settle(leg, match.status, match.reason);
      continue;
    }
    const key = leg.sportKey + "|" + match.event.id;
    byEvent.set(key, [...(byEvent.get(key) ?? []), { leg, target, event: match.event }]);
  }

  // 3. Per event: the main markets its legs need, then the alternate-lines
  // markets of only the legs whose line the main market didn't have.
  const selections = new Map<string, FanDuelSelection>();
  const finish = ({ leg, target }: Wanted, match: FanDuelMatch) => {
    const ladderQuestion = exactLadderOnly.get(leg.pickId);
    if (ladderQuestion && match.status !== "matched") {
      // FanDuel doesn't list this exact line for the game: the stored line stays in question, never sent as another.
      settle(leg, "needs_clarification", ladderQuestion);
      return;
    }
    let warning: string | null = null;
    let shown: Pick<FanDuelLegResult, "fanDuelSelection" | "sideCheck"> = {};
    if (match.status === "matched" || match.status === "adjusted") {
      // Last guard before a selection goes in the betslip: a team-sided bet's runner, as FanDuel lists it, is
      // resolved to a team again, independently of how it was found. Not the pick's team, or also its opponent:
      // not sent, whatever the price.
      const teamPick = "team" in target.outcome ? target.outcome.team : target.team;
      const runner = "team" in target.outcome ? match.outcome.name : target.team ? (match.outcome.description ?? "") : null;
      const sk = leg.sportKey ?? undefined;
      const sideCheck =
        teamPick && runner !== null
          ? { pickTeam: teamPick.team, runner, ok: teamNamesMatch(runner, teamPick.team, sk) && !teamNamesMatch(runner, teamPick.opponent, sk) }
          : null;
      shown = {
        fanDuelSelection: {
          name: match.outcome.name,
          description: match.outcome.description,
          market: (match.outcome.marketKey.startsWith("alternate_") ? "alternate " : "") + marketLabel(match.outcome.marketKey),
          line: match.outcome.point,
        },
        sideCheck,
      };
      if (sideCheck && !sideCheck.ok) {
        settle(leg, "side_unconfirmed", sideUnconfirmedRunner(sideCheck.pickTeam), null, null, null, shown);
        return;
      }
      // A price nowhere near the pick's is a different bet, whatever the market and line say: not sent, and never
      // shown as an adjusted line.
      const priced = checkPrice(leg, target, match.price, match.status === "adjusted" ? match.fanDuelLine : target.point, hasKickedOff(leg.gameTime, deps.now));
      if (priced.blocked) {
        settle(leg, "price_mismatch", priced.blocked);
        return;
      }
      warning = priced.warning;
    }
    if (match.status === "matched") {
      selections.set(leg.pickId, match.selection);
      settle(leg, "matched", null, match.price, null, warning, shown);
    } else if (match.status === "adjusted") {
      selections.set(leg.pickId, match.selection);
      const side = "name" in target.outcome && (target.outcome.name === "Over" || target.outcome.name === "Under") ? target.outcome.name : null;
      settle(leg, "adjusted", null, match.price, { pick: target.point!, fanDuel: match.fanDuelLine, side, worse: match.worse, quality: match.quality, delta: Math.round((match.fanDuelLine - target.point!) * 100) / 100 }, warning, shown);
    } else {
      settle(leg, match.status, match.reason);
    }
  };
  await Promise.all(
    Array.from(byEvent.values()).map(async (wanted) => {
      const { event } = wanted[0];
      const sportKey = event.sportKey;
      // A team-sided leg is matched by each runner's own team name, never by the event's home/away.
      const query = ({ leg, target }: Wanted, marketKeys: string[], nearest: boolean): FanDuelMatchQuery => ({
        marketKeys,
        outcomeName: "team" in target.outcome ? "" : target.outcome.name,
        ...("team" in target.outcome ? { teamOutcome: { ...target.outcome.team, sportKey: leg.sportKey ?? undefined } } : {}),
        ...(target.team
          ? { teamDescription: { ...target.team, sportKey: leg.sportKey ?? undefined } }
          : target.player
            ? { player: { name: target.player, sportKey: leg.sportKey ?? undefined } }
            : {}),
        point: target.point,
        ...(nearest && !exactLadderOnly.has(leg.pickId) ? { maxLineMove: target.maxLineMove, easier: target.easier } : {}),
      });

      const mainKeys = Array.from(new Set(wanted.map((w) => w.target.marketKey))).sort();
      const main = await deps.getEventMarkets(sportKey, event.id, mainKeys);
      const missed: Wanted[] = [];
      for (const w of wanted) {
        if (!main) {
          settle(w.leg, "error", feedProblem(deps, sportKey, event.id));
          continue;
        }
        // With an alternate market still to ask, only the pick's own line
        // counts here: the nearest line is chosen once every line is in hand.
        const alt = w.target.altMarketKey !== undefined && w.target.point !== undefined;
        const match = matchFanDuelOutcome(query(w, [w.target.marketKey], !alt), main);
        if (alt && (match.status === "not_found" || match.status === "market_unavailable" || match.status === "line_unavailable" || match.status === "side_unconfirmed")) missed.push(w);
        else finish(w, match);
      }
      if (!main || missed.length === 0) return;

      const altKeys = Array.from(new Set(missed.map((w) => w.target.altMarketKey!))).sort();
      const alternates = await deps.getEventMarkets(sportKey, event.id, altKeys);
      for (const w of missed) {
        if (!alternates) settle(w.leg, "error", feedProblem(deps, sportKey, event.id));
        else finish(w, matchFanDuelOutcome(query(w, [w.target.marketKey, w.target.altMarketKey!], true), [...main, ...alternates]));
      }
    })
  );

  // In the order the legs were asked for, each sent one with its own ids.
  const ordered = legs.map((l) => {
    const result = results.get(l.pickId)!;
    const selection = selections.get(l.pickId);
    return selection ? { ...result, selection } : result;
  });
  const sent = legs.map((l) => selections.get(l.pickId)).filter((s): s is FanDuelSelection => s !== undefined);
  return { url: buildFanDuelBetslipUrl(sent), legs: ordered };
}
