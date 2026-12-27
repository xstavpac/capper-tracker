// Team-total prices for every league that sells them as a game market (NFL, NCAAF, NBA, NCAAB, NHL), bought on
// demand at import.
//
// The day's odds snapshot carries h2h / spreads / totals only, so a team total ("Commanders TT over 16.5") was never
// priced from the feed and was stored at the -110 placeholder (DEFAULTED). In the 10 days to 2026-12-27 that was
// 24 of 25 NFL team totals, 10 of 10 NCAAF, 4 of 5 NBA and 2 of 2 NCAAB (the priced ones carried the capper's own
// odds). NHL full-game team totals were fixed the same way in nhl-event-odds.ts (PR #740); this generalizes that path
// to every league and adds the first half and the alternate ladder:
//   - the main market first: team_totals (full game) or team_totals_h1 (first half). One credit for one event.
//   - only when no book hangs the pick's exact number there, the alternate ladder: alternate_team_totals /
//     alternate_team_totals_h1 (FanDuel lists 14.5 to 30-odd for an NFL team in steps of 1, Over side). One more
//     credit, bought only on a miss.
//   - each bought at most once per event and market per 2 h (nba-prop-odds.ts fetchEventMarket: odds_prop_fetches
//     is the claim, the lines go to odds_prop_lines, never odds_snapshots), skipped for a started game, at >=95%
//     credit usage and without an API key, waited on for NBA_PROP_ODDS_TIMEOUT_MS at most. A market a book doesn't
//     sell for that game comes back empty and costs nothing.
//
// Which markets each league is asked for (TEAM_TOTAL_MARKETS) is what FanDuel listed in the captures in
// lib/parlay/__fixtures__/ (fanduel-event-nfl.json: team_totals, team_totals_h1 and both alternates; ncaaf: no
// first-half alternate; nhl: full game here, the 1st period in nhl-event-odds.ts) and lib/parlay/fanduel-link.ts
// PERIOD_MARKETS. NBA follows the NFL table there (its capture is preseason with game lines only); NCAAB has no
// FanDuel team total, but other books may hang one and an unsold market is free, so it is asked for too.
//
// Price rule - the pick's own team, side and exact line, never the nearest one. Books in preferred-book-first order
// (pricing-book.ts: FanDuel, the book the Parlay Generator sends to), then feed order.
//
// Outcome shape (Odds API event odds, the same for the alternates): `{ name: "Over" | "Under", description: "<team>",
// price, point }` - a player prop's shape, so propLinesFromBookmakers stores it as is, the team in playerName.
import { teamNamesMatch } from "@/lib/team-name-match";
import { resolveOddsGame, type OddsLoader } from "@/server/data/odds";
import { persistOddsApiUsage } from "@/server/data/odds-api-usage";
import {
  fetchEventMarket,
  prismaNbaPropOddsDeps,
  propLinesFromBookmakers,
  type EventMarketFetchOptions,
  type FetchRef,
  type NbaPropOddsDeps,
} from "@/server/data/nba-prop-odds";
import type { NhlEventPrice } from "@/server/data/nhl-event-odds";
import { preferredBookRow } from "@/server/data/pricing-book";

export const TEAM_TOTAL_ODDS_CALLER = "team-total-odds" as const;
const LOG_TAG = "[team-total-odds]";

export const prismaTeamTotalOddsDeps: NbaPropOddsDeps = {
  ...prismaNbaPropOddsDeps,
  logUsage: (input) => persistOddsApiUsage({ ...input, caller: TEAM_TOTAL_ODDS_CALLER }),
};

type TeamTotalMarkets = { main: string; alternate: string | null };
const FULL: TeamTotalMarkets = { main: "team_totals", alternate: "alternate_team_totals" };
const H1_WITH_ALT: TeamTotalMarkets = { main: "team_totals_h1", alternate: "alternate_team_totals_h1" };
const H1_MAIN: TeamTotalMarkets = { main: "team_totals_h1", alternate: null };

// Sport key -> period -> the markets a team total there is priced from. A league or period not listed is not priced.
export const TEAM_TOTAL_MARKETS: Record<string, Record<string, TeamTotalMarkets>> = {
  americanfootball_nfl: { FULL_GAME: FULL, FIRST_HALF: H1_WITH_ALT },
  americanfootball_ncaaf: { FULL_GAME: FULL, FIRST_HALF: H1_MAIN },
  basketball_nba: { FULL_GAME: FULL, FIRST_HALF: H1_WITH_ALT },
  basketball_ncaab: { FULL_GAME: FULL, FIRST_HALF: H1_MAIN },
  // The 1st period is priced in nhl-event-odds.ts (team_totals_p1), with the other NHL period bets.
  icehockey_nhl: { FULL_GAME: FULL },
};

export function teamTotalMarkets(sportKey: string | null | undefined, period: string | null | undefined): TeamTotalMarkets | null {
  if (!sportKey || !period) return null;
  return TEAM_TOTAL_MARKETS[sportKey]?.[period] ?? null;
}

type GameRef = { homeTeam: string; awayTeam: string; commenceTime: string };
export type TeamTotalPick = { team: "HOME" | "AWAY"; side: "Over" | "Under"; point: number; period: string };
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The price of a team total at its own team, side and exact line: the main market, then the alternate ladder on a
// miss. Never throws.
export async function findTeamTotalPrice(
  sportKey: string,
  game: GameRef,
  pick: TeamTotalPick,
  getOdds?: OddsLoader,
  deps: NbaPropOddsDeps = prismaTeamTotalOddsDeps
): Promise<NhlEventPrice> {
  const markets = teamTotalMarkets(sportKey, pick.period);
  if (!markets) return { price: null, reason: null };
  const fetchOpts: EventMarketFetchOptions = { sportKey, parseLines: propLinesFromBookmakers, logTag: LOG_TAG };
  try {
    const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
    if (!oddsGame) return { price: null, reason: "no_market" };
    // oddsGame is in the caller's orientation (resolveOddsGame mirrors a reversed listing), so HOME is its homeTeam.
    const team = pick.team === "HOME" ? oddsGame.homeTeam : oddsGame.awayTeam;
    const upcoming = Date.parse(oddsGame.commenceTime) > deps.now();

    let listed = false;
    let fetchedAny = false;
    let timedOut = false;
    const priceFrom = async (fetched: FetchRef): Promise<NhlEventPrice | null> => {
      fetchedAny = true;
      const atLine = (await deps.store.exactLine(fetched.id, pick.side, pick.point)).filter((r) => teamNamesMatch(r.playerName, team, sportKey));
      const row = preferredBookRow(atLine);
      if (row) return { price: row.price, book: row.bookKey, capturedAt: fetched.fetchedAt };
      if (!listed) listed = (await deps.store.playerNames(fetched.id)).some((n) => teamNamesMatch(n, team, sportKey));
      return null;
    };

    for (const marketKey of [markets.main, markets.alternate]) {
      if (!marketKey) continue;
      const fetched = await fetchEventMarket(oddsGame, marketKey, deps, fetchOpts);
      if (fetched === "timed_out") {
        timedOut = true;
        continue;
      }
      if (!fetched) continue;
      const priced = await priceFrom(fetched);
      if (priced) return priced;
    }
    if (listed) return { price: null, reason: "no_exact_line" };
    if (fetchedAny || timedOut) return { price: null, reason: "no_market" };
    // Nothing fetched: a started game, no key or the credit gate - the caller's own classification stands for a
    // started game, as for every other on-demand market.
    return { price: null, reason: upcoming ? "no_market" : null };
  } catch (err) {
    console.error(LOG_TAG + " could not price the team total", JSON.stringify({ sportKey, period: pick.period, error: errMsg(err) }));
    return { price: null, reason: "no_market" };
  }
}
