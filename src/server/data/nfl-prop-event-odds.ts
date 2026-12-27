// NFL player-prop prices at import: the day's snapshot first, then markets bought on demand for the pick's one event.
//
// The day's snapshot carries each book's MAIN line for the props in NFL_PROP_MARKET_KEYS (nfl-prop-odds.ts), seeded
// once a day for every game. A pick is priced at its exact line only, so two kinds of NFL prop used to stay at the
// -110 placeholder:
//   - the player is listed, but at another number (a capper's "Tuten Over 63.5 rushing yards" against a 64.5 main
//     line). These are priced from the market's alternate ladder (`<main key>_alternate`, e.g.
//     player_rush_yds_alternate), which carries the books' other numbers and the "X+" milestones (Over X-0.5).
//     Pinnacle sells no alternate prop lines, so this is FanDuel's ladder in practice (PRICING_BOOKS, then feed
//     order).
//     Only Pinnacle's, FanDuel's and DraftKings' rungs are stored (nba-prop-odds.ts ALT_PROP_STORED_BOOKS).
//   - the stat's market is not in the snapshot: rush attempts and interceptions, or any snapshot market a game was
//     seeded without (a game on a later day's slate). Its main market is bought for the one event instead.
// Both go through nba-prop-odds.ts fetchEventMarket: one market per request, 1 credit per market a book returns (an
// answer with no books is free), bought at most once per event and market per 2 h (odds_prop_fetches is the claim),
// lines kept in odds_prop_lines and read back only at the pick's own side and line, skipped for a started game, at
// >=95% credit usage and with no API key, and waited on for NBA_PROP_ODDS_TIMEOUT_MS at most.
//
// An alternate ladder is bought only for a player the main market lists: a player no book offers there has no
// alternate line either, so that pick is not worth a credit.
//
// Unpriced reasons: listed but not at the pick's number -> no_exact_line; not listed, or nothing to read -> no_market;
// a started game, no key or the credit gate with nothing fetched -> null (the caller's own classification stands).
import { isLikelyDuplicateName } from "@/lib/fuzzy-match";
import type { PlayerPropMarket } from "@/lib/bet-line";
import { resolveOddsGame, type OddsGame, type OddsLoader } from "@/server/data/odds";
import { persistOddsApiUsage } from "@/server/data/odds-api-usage";
import {
  fetchEventMarket,
  altPropLinesFromBookmakers,
  playerNameKey,
  prismaAltPropOddsDeps,
  prismaNbaPropOddsDeps,
  propLinesFromBookmakers,
  type EventMarketFetchOptions,
  type FetchRef,
  type NbaPropOddsDeps,
} from "@/server/data/nba-prop-odds";
import { PLAYER_PROP_ODDS_MARKET_KEYS, normalizePlayerPropLines, resolvePropPointFromGame } from "@/server/data/nfl-prop-odds";
import { preferredBookRow } from "@/server/data/pricing-book";

export const NFL_SPORT_KEY = "americanfootball_nfl";
export const NFL_EVENT_PROP_ODDS_CALLER = "nfl-prop-odds" as const;
const LOG_TAG = "[nfl-prop-event-odds]";

// The stats the snapshot never carries: their main market is bought per event when a pick needs it.
export const NFL_ON_DEMAND_PROP_MARKET_KEYS: Partial<Record<PlayerPropMarket, string>> = {
  RUSH_ATTEMPTS: "player_rush_attempts",
  PASS_INTERCEPTIONS: "player_pass_interceptions",
};

// Every NFL stat that has an Over/Under market this file can price, and that market's key.
export function nflPropMainMarketKey(market: string): string | null {
  return (PLAYER_PROP_ODDS_MARKET_KEYS as Record<string, string | undefined>)[market] ?? NFL_ON_DEMAND_PROP_MARKET_KEYS[market as PlayerPropMarket] ?? null;
}

// Narrows a parsed prop market to the NFL Over/Under stats findNflPropPrice prices.
export function isNflPricedPropMarket(market: string): market is PlayerPropMarket {
  return nflPropMainMarketKey(market) !== null;
}

// The Odds API's alternate ladder for a player-prop main market (betting-markets docs: `<key>_alternate`).
export function altPropMarketKey(mainKey: string): string {
  return mainKey + "_alternate";
}

export const prismaNflEventPropOddsDeps: NbaPropOddsDeps = {
  ...prismaNbaPropOddsDeps,
  logUsage: (input) => persistOddsApiUsage({ ...input, caller: NFL_EVENT_PROP_ODDS_CALLER }),
};

// Which of the book's player names the capper's typed name is: one spelling after case, punctuation, accents and a
// suffix are ignored, else the one name the fuzzy match (the snapshot path's own rule) allows. Two candidates -> none,
// so a price is never read off the wrong player.
export function matchBookPlayer(typed: string, bookNames: readonly string[]): string | null {
  const distinct = [...new Map(bookNames.map((n) => [playerNameKey(n), n])).values()];
  const exact = distinct.filter((n) => playerNameKey(n) === playerNameKey(typed));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const near = distinct.filter((n) => isLikelyDuplicateName(n, typed));
  return near.length === 1 ? near[0] : null;
}

// Whether the snapshot's main market for this stat lists the player at all (any side, any number), and whether the
// game carries that market at all.
export function snapshotListing(game: OddsGame, marketKey: string, playerName: string): { carried: boolean; listed: boolean } {
  const lines = normalizePlayerPropLines(game).filter((l) => l.marketKey === marketKey);
  return { carried: lines.length > 0, listed: matchBookPlayer(playerName, lines.map((l) => l.playerName)) !== null };
}

export type NflPropQuery = { playerName: string; propMarket: PlayerPropMarket; side: "Over" | "Under"; point: number };
export type NflPropPrice =
  // capturedAt null: read off the day's snapshot (the caller stamps the snapshot's own time).
  | { price: number; book: string; capturedAt: Date | null }
  | { price: null; reason: "no_exact_line" | "no_market" | null };

type EventLookup = { priced: { price: number; book: string; capturedAt: Date } | null; listed: boolean; fetched: boolean };

// One event market: its row at the pick's player, side and line, and whether the player is in it at all.
async function lookUp(game: OddsGame, marketKey: string, prop: NflPropQuery, deps: NbaPropOddsDeps, opts: EventMarketFetchOptions): Promise<EventLookup> {
  const fetched: FetchRef | null | "timed_out" = await fetchEventMarket(game, marketKey, deps, opts);
  if (fetched === "timed_out" || !fetched) return { priced: null, listed: false, fetched: fetched === "timed_out" };
  const who = matchBookPlayer(prop.playerName, await deps.store.playerNames(fetched.id));
  if (!who) return { priced: null, listed: false, fetched: true };
  const key = playerNameKey(who);
  const row = preferredBookRow((await deps.store.exactLine(fetched.id, prop.side, prop.point)).filter((r) => playerNameKey(r.playerName) === key));
  return { priced: row ? { price: row.price, book: row.bookKey, capturedAt: fetched.fetchedAt } : null, listed: true, fetched: true };
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The price of an NFL Over/Under prop at its own player, side and exact line. `buy` false: the snapshot only (no
// request is ever made). Never throws.
export async function findNflPropPrice(
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  prop: NflPropQuery,
  getOdds: OddsLoader | undefined,
  { buy, deps = prismaNflEventPropOddsDeps, altDeps = prismaAltPropOddsDeps }: { buy: boolean; deps?: NbaPropOddsDeps; altDeps?: NbaPropOddsDeps }
): Promise<NflPropPrice> {
  const mainKey = nflPropMainMarketKey(prop.propMarket);
  if (!mainKey) return { price: null, reason: null };
  try {
    const oddsGame = await resolveOddsGame(NFL_SPORT_KEY, game, getOdds);
    if (!oddsGame) return { price: null, reason: "no_market" };

    const inSnapshot = (Object.values(PLAYER_PROP_ODDS_MARKET_KEYS) as string[]).includes(mainKey);
    let listed = false;
    let carried = false;
    if (inSnapshot) {
      const snap = resolvePropPointFromGame(oddsGame, prop);
      if (snap) return { price: snap.price, book: snap.book, capturedAt: null };
      ({ carried, listed } = snapshotListing(oddsGame, mainKey, prop.playerName));
    }
    const upcoming = Date.parse(oddsGame.commenceTime) > deps.now();
    if (!buy) return { price: null, reason: listed ? "no_exact_line" : upcoming ? "no_market" : null };

    let fetchedAny = false;
    // The main market per event: a stat the snapshot never carries, or a game it was seeded without.
    if (!carried) {
      const main = await lookUp(oddsGame, mainKey, prop, deps, { sportKey: NFL_SPORT_KEY, parseLines: propLinesFromBookmakers, logTag: LOG_TAG });
      if (main.priced) return main.priced;
      listed = main.listed;
      fetchedAny = main.fetched;
    }
    if (listed) {
      const alt = await lookUp(oddsGame, altPropMarketKey(mainKey), prop, altDeps, { sportKey: NFL_SPORT_KEY, parseLines: altPropLinesFromBookmakers, logTag: "[alt-prop-odds]" });
      if (alt.priced) return alt.priced;
      return { price: null, reason: "no_exact_line" };
    }
    if (fetchedAny) return { price: null, reason: "no_market" };
    return { price: null, reason: upcoming ? "no_market" : null };
  } catch (err) {
    console.error(LOG_TAG + " could not price the pick", JSON.stringify({ propMarket: prop.propMarket, error: errMsg(err) }));
    return { price: null, reason: "no_market" };
  }
}
