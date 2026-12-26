// NHL team-total and 3-way moneyline prices, bought on demand at import.
//
// Two NHL bets used to be stored at the -110 placeholder (DEFAULTED) far more often than not:
//   - a team total ("Maple Leafs TT under 3.5"): the day's odds snapshot carries h2h / spreads / totals only, so
//     no team-total pick was ever priced from the feed (24 of 24 NHL team totals without a stated price, to
//     2026-12-26);
//   - a regulation (3-way) moneyline imported before its game day: the snapshot's h2h_3_way is only bought for
//     the day's own games (nhl-goal-scorer-odds.ts seedNhlGoalScorerOddsForToday), so a pick posted the day
//     before found no 3-way market and kept -110 (all three such picks to 2026-12-26).
// Both now buy the one market they need for their one event - team_totals, or h2h_3_way when the snapshot has no
// usable one - through the same path as NBA player props (nba-prop-odds.ts fetchEventMarket): 1 credit per market
// per region, bought at most once per event and market per 2 h (odds_prop_fetches is the claim), the lines kept in
// odds_prop_lines (never in odds_snapshots, so the day's row stays the size it is), skipped for a started game, at
// >=95% credit usage and without an API key, and waited on for NBA_PROP_ODDS_TIMEOUT_MS at most.
//
// Price rule - the pick's own team, side and exact line, never the nearest one. Books in FanDuel-first order
// (FanDuel is the book the Parlay Generator sends to), then feed order. For the 3-way, DraftKings is never read
// (nhl-goal-scorer-odds.ts THREE_WAY_EXCLUDED_BOOKS has why).
//
// Period bets (1st / 2nd / 3rd period moneyline, spread, total, and the 1st-period team total) work the same way
// from the event's period markets - h2h_pN, spreads_pN, totals_pN, team_totals_p1 - none of which the day's snapshot
// carries (it is full-game only), so before this every NHL period pick was stored at -110 (57 of 57 first-period
// totals to 2026-12-26). Keys and outcome shapes as FanDuel lists them in lib/parlay/__fixtures__/fanduel-event-nhl.json
// (h2h_pN is the 2-way period moneyline; the 3-way one is h2h_3_way_pN and is not read).
//
// team_totals outcome shape (Odds API event odds, also read by lib/parlay/fanduel-link.ts): `{ name: "Over" |
// "Under", description: "<team>", price, point }` - the same shape as a player prop, so propLinesFromBookmakers
// stores it as is, the team in playerName.
import { teamNamesMatch } from "@/lib/team-name-match";
import { resolveOddsGame, type OddsGame, type OddsLoader } from "@/server/data/odds";
import { persistOddsApiUsage } from "@/server/data/odds-api-usage";
import {
  fetchEventMarket,
  prismaNbaPropOddsDeps,
  propLinesFromBookmakers,
  type EventMarketFetchOptions,
  type ExactLineRow,
  type NbaPropOddsDeps,
  type PropLineRow,
} from "@/server/data/nba-prop-odds";
import { NHL_THREE_WAY_MARKET_KEY, PREFERRED_BOOK, THREE_WAY_EXCLUDED_BOOKS, resolveThreeWayOddsFromGame } from "@/server/data/nhl-goal-scorer-odds";

export const NHL_SPORT_KEY = "icehockey_nhl";
export const NHL_TEAM_TOTALS_MARKET_KEY = "team_totals";
export const NHL_EVENT_ODDS_CALLER = "nhl-event-odds" as const;
const LOG_TAG = "[nhl-event-odds]";

// The NBA prop path's storage and fetch, logged under its own caller.
export const prismaNhlEventOddsDeps: NbaPropOddsDeps = {
  ...prismaNbaPropOddsDeps,
  logUsage: (input) => persistOddsApiUsage({ ...input, caller: NHL_EVENT_ODDS_CALLER }),
};

// Every outcome of a complete 3-way market (one that lists a "Draw"), in feed order: the team or "Draw" in
// playerName, side "Yes", no point.
export function threeWayLinesFromBookmakers(bookmakers: OddsGame["bookmakers"], marketKey: string): PropLineRow[] {
  const rows: PropLineRow[] = [];
  bookmakers.forEach((bookmaker, bookOrder) => {
    for (const market of bookmaker.markets ?? []) {
      if (market.key !== marketKey) continue;
      if (!(market.outcomes ?? []).some((o) => o.name === "Draw")) continue;
      const lastUpdate = market.last_update ? new Date(market.last_update) : null;
      for (const o of market.outcomes ?? []) {
        if (!o.name || typeof o.price !== "number") continue;
        rows.push({
          bookOrder,
          bookKey: bookmaker.key,
          playerName: o.name,
          side: "Yes",
          point: null,
          price: o.price,
          bookLastUpdate: lastUpdate && !Number.isNaN(lastUpdate.getTime()) ? lastUpdate : null,
        });
      }
    }
  });
  return rows;
}

const TEAM_TOTAL_FETCH: EventMarketFetchOptions = { sportKey: NHL_SPORT_KEY, parseLines: propLinesFromBookmakers, logTag: LOG_TAG };
const THREE_WAY_FETCH: EventMarketFetchOptions = { sportKey: NHL_SPORT_KEY, parseLines: threeWayLinesFromBookmakers, logTag: LOG_TAG };

// FanDuel's row when it has one, else the first book in feed order. `excluded` books are never read.
export function preferredBookRow<T extends Pick<ExactLineRow, "bookOrder" | "bookKey">>(rows: readonly T[], excluded: ReadonlySet<string> = new Set()): T | null {
  const usable = rows.filter((r) => !excluded.has(r.bookKey));
  const fanduel = usable.find((r) => r.bookKey === PREFERRED_BOOK);
  if (fanduel) return fanduel;
  let best: T | null = null;
  for (const r of usable) if (!best || r.bookOrder < best.bookOrder) best = r;
  return best;
}

export type NhlEventPrice =
  | { price: number; book: string; capturedAt: Date }
  // reason null: nothing to add to the caller's own classification (a started game, no Odds API key).
  | { price: null; reason: "no_exact_line" | "no_market" | null };

type GameRef = { homeTeam: string; awayTeam: string; commenceTime: string };
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The price of an NHL full-game team total at its own team, side and exact line. Never throws.
export async function findNhlTeamTotalPrice(
  game: GameRef,
  pick: { team: "HOME" | "AWAY"; side: "Over" | "Under"; point: number },
  getOdds?: OddsLoader,
  deps: NbaPropOddsDeps = prismaNhlEventOddsDeps
): Promise<NhlEventPrice> {
  try {
    const oddsGame = await resolveOddsGame(NHL_SPORT_KEY, game, getOdds);
    if (!oddsGame) return { price: null, reason: "no_market" };
    const fetched = await fetchEventMarket(oddsGame, NHL_TEAM_TOTALS_MARKET_KEY, deps, TEAM_TOTAL_FETCH);
    if (fetched === "timed_out") return { price: null, reason: "no_market" };
    if (!fetched) return { price: null, reason: Date.parse(oddsGame.commenceTime) > deps.now() ? "no_market" : null };

    // oddsGame is in the caller's orientation (resolveOddsGame mirrors a reversed listing), so HOME is its homeTeam.
    const team = pick.team === "HOME" ? oddsGame.homeTeam : oddsGame.awayTeam;
    const atLine = (await deps.store.exactLine(fetched.id, pick.side, pick.point)).filter((r) => teamNamesMatch(r.playerName, team, NHL_SPORT_KEY));
    const row = preferredBookRow(atLine);
    if (row) return { price: row.price, book: row.bookKey, capturedAt: fetched.fetchedAt };
    const listed = (await deps.store.playerNames(fetched.id)).some((n) => teamNamesMatch(n, team, NHL_SPORT_KEY));
    return { price: null, reason: listed ? "no_exact_line" : "no_market" };
  } catch (err) {
    console.error(LOG_TAG + " could not price the team total", JSON.stringify({ error: errMsg(err) }));
    return { price: null, reason: "no_market" };
  }
}

// The price of an NHL 3-way (regulation) moneyline outcome. The day's snapshot first - a game on today's slate
// already carries h2h_3_way, at no cost. Only when it has no usable 3-way market (the game is on a later day's slate)
// and `buy` is on is the event's h2h_3_way bought. Never throws.
export async function findNhlThreeWayPrice(
  game: GameRef,
  side: "HOME" | "AWAY" | "DRAW",
  getOdds: OddsLoader | undefined,
  { buy, deps = prismaNhlEventOddsDeps }: { buy: boolean; deps?: NbaPropOddsDeps }
): Promise<NhlEventPrice | { price: number; book: null; capturedAt: null }> {
  try {
    const oddsGame = await resolveOddsGame(NHL_SPORT_KEY, game, getOdds);
    if (!oddsGame) return { price: null, reason: "no_market" };
    const fromSnapshot = resolveThreeWayOddsFromGame(oddsGame, side);
    // Priced off the snapshot: the caller stamps the snapshot's own time, as for every other snapshot price.
    if (fromSnapshot !== null) return { price: fromSnapshot, book: null, capturedAt: null };
    if (!buy) return { price: null, reason: "no_market" };

    const fetched = await fetchEventMarket(oddsGame, NHL_THREE_WAY_MARKET_KEY, deps, THREE_WAY_FETCH);
    if (fetched === "timed_out") return { price: null, reason: "no_market" };
    if (!fetched) return { price: null, reason: Date.parse(oddsGame.commenceTime) > deps.now() ? "no_market" : null };

    const rows = await deps.store.exactLine(fetched.id, "Yes", null);
    const team = side === "HOME" ? oddsGame.homeTeam : side === "AWAY" ? oddsGame.awayTeam : null;
    const mine = rows.filter((r) => (team === null ? r.playerName === "Draw" : teamNamesMatch(r.playerName, team, NHL_SPORT_KEY)));
    const row = preferredBookRow(mine, THREE_WAY_EXCLUDED_BOOKS);
    return row ? { price: row.price, book: row.bookKey, capturedAt: fetched.fetchedAt } : { price: null, reason: "no_market" };
  } catch (err) {
    console.error(LOG_TAG + " could not price the 3-way moneyline", JSON.stringify({ error: errMsg(err) }));
    return { price: null, reason: "no_market" };
  }
}

// ---------------------------------------------------------------------------
// Period bets
// ---------------------------------------------------------------------------

const PERIOD_SUFFIX: Record<string, string> = { FIRST_PERIOD: "_p1", SECOND_PERIOD: "_p2", THIRD_PERIOD: "_p3" };
export type NhlPeriodBet = "MONEYLINE" | "SPREAD" | "TOTAL" | "TEAM_TOTAL";

// The event market a period bet is priced from, or null when there is none to buy: an unknown period, or a team
// total outside the 1st period (FanDuel sells team totals for the 1st period only - lib/parlay/fanduel-link.ts).
export function nhlPeriodMarketKey(betType: string, period: string | undefined): string | null {
  const suffix = period ? PERIOD_SUFFIX[period] : undefined;
  if (!suffix) return null;
  if (betType === "MONEYLINE") return "h2h" + suffix;
  if (betType === "SPREAD") return "spreads" + suffix;
  if (betType === "TOTAL") return "totals" + suffix;
  if (betType === "TEAM_TOTAL" && suffix === "_p1") return "team_totals" + suffix;
  return null;
}

// Every outcome of `marketKey`, in feed order, in one row shape for all four markets:
//   - Over / Under (totals, team totals): side Over/Under, the team in playerName for a team total ("" for a game
//     total, which has no description), the point;
//   - a team outcome (moneyline, spread): side "Yes", the team in playerName, the signed point for a spread (none for
//     a moneyline).
export function eventLineRowsFromBookmakers(bookmakers: OddsGame["bookmakers"], marketKey: string): PropLineRow[] {
  const rows: PropLineRow[] = [];
  bookmakers.forEach((bookmaker, bookOrder) => {
    for (const market of bookmaker.markets ?? []) {
      if (market.key !== marketKey) continue;
      const lastUpdate = market.last_update ? new Date(market.last_update) : null;
      for (const o of market.outcomes ?? []) {
        if (!o.name || typeof o.price !== "number") continue;
        const overUnder = o.name === "Over" || o.name === "Under";
        rows.push({
          bookOrder,
          bookKey: bookmaker.key,
          playerName: overUnder ? o.description ?? "" : o.name,
          side: overUnder ? (o.name as "Over" | "Under") : "Yes",
          point: typeof o.point === "number" ? o.point : null,
          price: o.price,
          bookLastUpdate: lastUpdate && !Number.isNaN(lastUpdate.getTime()) ? lastUpdate : null,
        });
      }
    }
  });
  return rows;
}

const PERIOD_FETCH: EventMarketFetchOptions = { sportKey: NHL_SPORT_KEY, parseLines: eventLineRowsFromBookmakers, logTag: LOG_TAG };

export type NhlPeriodPick = {
  betType: NhlPeriodBet;
  period: string;
  // The team the bet is on (moneyline, spread, team total); null for a game total.
  team: "HOME" | "AWAY" | null;
  // Over / Under for a total or team total; null for a moneyline or spread.
  side: "Over" | "Under" | null;
  // The pick's own number: the team's signed spread, or the total; null for a moneyline.
  point: number | null;
};

// The price of an NHL period bet at its own team, side and exact line, bought on demand from the event's period
// market. Never throws.
export async function findNhlPeriodPrice(game: GameRef, pick: NhlPeriodPick, getOdds?: OddsLoader, deps: NbaPropOddsDeps = prismaNhlEventOddsDeps): Promise<NhlEventPrice> {
  const marketKey = nhlPeriodMarketKey(pick.betType, pick.period);
  if (!marketKey) return { price: null, reason: null };
  const overUnder = pick.betType === "TOTAL" || pick.betType === "TEAM_TOTAL";
  // Nothing to price at: a team bet with no team, an over/under with no side, a line bet with no number.
  if ((pick.betType !== "TOTAL" && pick.team === null) || (overUnder && pick.side === null) || (pick.betType !== "MONEYLINE" && pick.point === null)) {
    return { price: null, reason: null };
  }
  try {
    const oddsGame = await resolveOddsGame(NHL_SPORT_KEY, game, getOdds);
    if (!oddsGame) return { price: null, reason: "no_market" };
    const fetched = await fetchEventMarket(oddsGame, marketKey, deps, PERIOD_FETCH);
    if (fetched === "timed_out") return { price: null, reason: "no_market" };
    if (!fetched) return { price: null, reason: Date.parse(oddsGame.commenceTime) > deps.now() ? "no_market" : null };

    const team = pick.team === "HOME" ? oddsGame.homeTeam : pick.team === "AWAY" ? oddsGame.awayTeam : null;
    const mine = (r: { playerName: string }) => (team === null ? r.playerName === "" : teamNamesMatch(r.playerName, team, NHL_SPORT_KEY));
    const rows = await deps.store.exactLine(fetched.id, overUnder ? pick.side! : "Yes", pick.betType === "MONEYLINE" ? null : pick.point);
    const row = preferredBookRow(rows.filter(mine));
    if (row) return { price: row.price, book: row.bookKey, capturedAt: fetched.fetchedAt };
    // The market is there but no book hangs this exact number: say so, never price off the nearest one.
    const listed = (await deps.store.playerNames(fetched.id)).length > 0;
    return { price: null, reason: listed && pick.betType !== "MONEYLINE" ? "no_exact_line" : "no_market" };
  } catch (err) {
    console.error(LOG_TAG + " could not price the period bet", JSON.stringify({ marketKey, error: errMsg(err) }));
    return { price: null, reason: "no_market" };
  }
}
