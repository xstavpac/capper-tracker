// NFL player-prop odds: event-level fetch + normalization, deliberately
// narrower than the Odds API's full NFL player-prop catalog - every market
// key here has a confirmed extraction path this codebase can already
// resolve a real stat line against (passing: getNflPlayerTdStats's passing
// fields + selectQbPasserRow; rushing/receiving/receptions: extractRushingRows
// / extractReceivingRows in nfl-rushing-receiving-rows.ts), so ingesting a
// line is never pure wasted credit spend on something nothing can ever
// check. Grading itself (turning a stored line + the matching extracted stat
// into a win/loss) is separate, later work for each market - not done here
// for rushing/receiving/receptions, same as it wasn't done in the PR that
// first added the passing markets.
//
// Two shapes are confirmed live (not from docs, not guessed - see the header
// on PLAYER_ANYTIME_TD_MARKET_KEY below for the exact verification):
//   - player_pass_tds / player_pass_yds / player_pass_attempts /
//     player_pass_completions / player_rush_yds / player_reception_yds /
//     player_receptions: two-sided (Over/Under), always carries a `point`
//     (the line). The three rushing/receiving markets were confirmed live
//     2026-09-14 the same way as player_anytime_td - see their own note
//     below.
//   - player_anytime_td: ONE-SIDED ("Yes" only - there is no "No" outcome
//     at all, from any of the 9 bookmakers observed), NEVER carries a
//     `point`. Also carries two kinds of non-player outcomes that must be
//     excluded rather than mis-normalized as a player: a team-defense
//     scoring entry (e.g. "Kansas City Chiefs D/ST", "Denver Broncos
//     Defense" - the suffix isn't consistent across books) and, on at
//     least one book (Fanatics), a literal "No Scorer" outcome (the price
//     on nobody scoring a TD in the game at all).
import { revalidateTag } from "next/cache";
import type { OddsGame, OddsApiCredits } from "@/server/data/odds";
import { ODDS_API_BASE_URL, readOddsApiCredits, resolveOddsGame, type OddsLoader } from "@/server/data/odds";
import { getLatestCreditUsageLevel, persistOddsApiUsage, type OddsApiCaller } from "@/server/data/odds-api-usage";
import { mergeOddsEventBookmakers, readOddsEventSummaries } from "@/server/data/odds-projections";
import { easternDateKey } from "@/lib/dates";
import { cacheKeys } from "@/lib/cache-keys";
import type { PlayerPropMarket } from "@/lib/bet-line";
import { isLikelyDuplicateName } from "@/lib/fuzzy-match";
import { PRICING_BOOKMAKERS_PARAM, pricingBooks } from "@/server/data/pricing-book";

const NFL_SPORT_KEY = "americanfootball_nfl";

export const NFL_PROP_MARKET_KEYS = [
  "player_pass_tds",
  "player_pass_yds",
  "player_pass_attempts",
  "player_pass_completions",
  "player_anytime_td",
  "player_rush_yds",
  "player_reception_yds",
  "player_receptions",
  "player_rush_reception_yds",
  "player_pass_rush_yds",
] as const;

export type NflPropMarketKey = (typeof NFL_PROP_MARKET_KEYS)[number];

// Confirmed live 2026-09-14 against a real, current NFL event (Denver
// Broncos @ Kansas City Chiefs, commence_time 2026-09-15T00:15:00Z) via
// GET /v4/sports/americanfootball_nfl/events/{eventId}/odds
//   ?regions=us&markets=player_anytime_td&oddsFormat=american
// using the production $30/20K key (confirmed via x-requests-remaining
// dropping 20000 -> 19999 on this exact call, i.e. this call cost exactly 1
// credit - matches the documented cost=markets×regions formula). Real
// response saved verbatim at
// __fixtures__/odds-api-event-anytime-td-response.json. Every one of the 9
// bookmakers present (draftkings, williamhill_us, fanatics, fanduel,
// betonlineag, betmgm, bovada, betrivers) returned outcomes shaped
// `{ name: "Yes", description: "<player or team-defense name>", price }` -
// no bookmaker sent a "No" outcome or a `point` field anywhere in this
// market. This is the only market confirmed one-sided this way; the four
// passing markets are two-sided/point-bearing per the Odds API's own
// published docs example (David Blough, player_pass_tds: Over/Under with
// point 0.5) - see __fixtures__/odds-api-event-pass-tds-doc-example.json,
// which is doc-derived, not independently live-verified the way
// player_anytime_td is.
//
// player_rush_yds / player_reception_yds / player_receptions were separately
// confirmed live 2026-09-14 against the same event (Denver Broncos @ Kansas
// City Chiefs) via one bundled call:
//   GET /v4/sports/americanfootball_nfl/events/{eventId}/odds
//     ?regions=us&markets=player_rush_yds,player_reception_yds,player_receptions&oddsFormat=american
// (confirmed via x-requests-remaining dropping 19980 -> 19977, i.e. exactly 3
// credits for 3 markets × 1 region - matches the documented cost formula).
// All 346 outcomes across 6 bookmakers (draftkings, fanatics, fanduel,
// betonlineag, bovada, betrivers) were two-sided Over/Under, every one
// carrying a `point`, same shape as the passing markets - no
// player_anytime_td-style surprises (no one-sided market, no missing
// `point`, no non-player sentinel outcomes observed). Real response saved
// verbatim at __fixtures__/odds-api-event-rush-rec-response.json.
//
// player_rush_reception_yds / player_pass_rush_yds (combined-category
// markets - a single Over/Under line on the SUM of two stat categories, the
// NFL analog of NBA's points+rebounds+assists) were separately confirmed
// live 2026-09-17 against a real, current NFL event (Detroit Lions @ Buffalo
// Bills, commence_time 2026-09-18T00:15:00Z) via:
//   GET /v4/sports/americanfootball_nfl/events/{eventId}/odds
//     ?regions=us&markets=player_rush_reception_yds,player_pass_rush_yds,player_pass_rush_reception_yds,player_rush_reception_tds,player_pass_rush_reception_tds&oddsFormat=american
// (confirmed via x-requests-remaining dropping 19395 -> 19392, i.e. 3
// credits - only 3 of the 5 requested markets were actually returned by any
// bookmaker for this game/date, matching the documented "cost = markets
// RETURNED × regions" formula, not markets requested). Both confirmed
// markets were two-sided Over/Under with a `point`, same shape as every
// other market in this file:
//   - player_rush_reception_yds: Jahmyr Gibbs (DET) Over/Under 123.5-124.5,
//     James Cook (BUF) 99.5-103.5, on draftkings/fanduel/betmgm/betrivers.
//   - player_pass_rush_yds: Josh Allen (BUF) Over/Under 290.5-291.5, on
//     draftkings/betmgm/betrivers.
// Real response saved verbatim at
// __fixtures__/odds-api-event-combined-props-response.json.
//
// Two markets requested in the same call were NOT added to
// NFL_PROP_MARKET_KEYS above, deliberately withheld pending stronger
// confirmation:
//   - player_pass_rush_reception_yds (the 3-way pass+rush+rec combo, the
//     true PRA equivalent): DID come back, but only on Fanatics and only for
//     Gibbs (a non-passer) at 120.5 - suspiciously close to his rush+rec
//     line, not proof this market behaves sensibly when offered on an actual
//     QB. Hold until confirmed live on a real passer.
//   - player_rush_reception_tds / player_pass_rush_reception_tds (combined
//     TD variants): documented by the provider (see betting-markets.html)
//     but NOT returned by any bookmaker in this call at all - unconfirmed
//     live, same bar every other market in this file had to clear.
export const PLAYER_ANYTIME_TD_MARKET_KEY: NflPropMarketKey = "player_anytime_td";

// Sentinel non-player outcomes observed on real player_anytime_td responses.
// "No Scorer" (Fanatics) prices the field "nobody scores a TD" - not a
// player prop line at all, and would otherwise land in storage looking like
// a player named "No Scorer".
const ANYTIME_TD_NON_PLAYER_SENTINELS = new Set(["No Scorer"]);

export type PlayerPropLine = {
  eventId: string;
  marketKey: NflPropMarketKey;
  bookmakerKey: string;
  bookmakerTitle: string;
  playerName: string;
  // "Over" | "Under" for the four numeric props; always "Yes" for
  // player_anytime_td (see header - there is no "No" side in real data).
  side: string;
  // The line (e.g. 1.5 for "Over 1.5 Passing TDs"). Always null for
  // player_anytime_td - confirmed live, not defaulted defensively.
  point: number | null;
  price: number;
  lastUpdate: string | null;
  // Single string identity for map keys / dedupe - equivalent to the tuple
  // (eventId, marketKey, playerName, side, point), so "Josh Allen Anytime
  // TD" (player_anytime_td|Josh Allen|Yes|null) and "Josh Allen Over 1.5
  // Passing TDs" (player_pass_tds|Josh Allen|Over|1.5) can never collide -
  // marketKey alone already guarantees that, this just makes it explicit
  // and greppable rather than relying on callers to remember to include it.
  lineKey: string;
};

function isTeamName(description: string, game: OddsGame): boolean {
  // Team-defense scoring outcomes are labeled inconsistently across books
  // ("Kansas City Chiefs D/ST" on DraftKings/BetMGM, "Denver Broncos
  // Defense" on FanDuel - both confirmed live on the same event) - rather
  // than enumerate every suffix a book might use, this checks whether the
  // outcome is about one of THIS game's two teams at all, which every
  // observed defense-outcome spelling satisfies and no real player name
  // ever does (no NFL player is named after their team's city+nickname).
  return description.startsWith(game.homeTeam) || description.startsWith(game.awayTeam);
}

// Pure normalization over an already-fetched/cached OddsGame (the same
// shape getOddsForSport already returns/stores) - does not fetch anything
// itself. Restricted to bookmakers/markets whose key is one of
// NFL_PROP_MARKET_KEYS; every other market on the game (h2h, spreads,
// totals, any prop beyond these five) is ignored here, not stripped from
// storage - this function only picks out what it normalizes, the raw
// OddsGame blob keeps everything the API returned.
export function normalizePlayerPropLines(game: OddsGame): PlayerPropLine[] {
  const lines: PlayerPropLine[] = [];

  // Pricing order (pricing-book.ts), so the first matching line below is the preferred book's.
  for (const bookmaker of pricingBooks(game)) {
    for (const market of bookmaker.markets) {
      if (!(NFL_PROP_MARKET_KEYS as readonly string[]).includes(market.key)) continue;
      const marketKey = market.key as NflPropMarketKey;

      for (const outcome of market.outcomes) {
        const playerName = outcome.description;
        if (!playerName) continue; // can't identify the subject - skip rather than store an anonymous line

        if (marketKey === PLAYER_ANYTIME_TD_MARKET_KEY) {
          if (ANYTIME_TD_NON_PLAYER_SENTINELS.has(playerName)) continue;
          if (isTeamName(playerName, game)) continue;
        }

        const point = marketKey === PLAYER_ANYTIME_TD_MARKET_KEY ? null : outcome.point ?? null;
        const side = outcome.name;

        lines.push({
          eventId: game.id,
          marketKey,
          bookmakerKey: bookmaker.key,
          bookmakerTitle: bookmaker.title,
          playerName,
          side,
          point,
          price: outcome.price,
          lastUpdate: market.last_update ?? null,
          lineKey: [game.id, marketKey, playerName, side, point ?? "null"].join("|"),
        });
      }
    }
  }

  return lines;
}

// One HTTP request per event, all eight markets bundled into one `markets`
// param (the Odds API's own documented pattern for this endpoint - see this
// file's header) rather than eight separate per-market requests. Per the
// Odds API's documented cost formula (cost = markets returned × regions),
// bundling doesn't reduce credit cost vs. eight separate 1-market calls, but
// it does mean one round-trip instead of eight, and matches how the
// provider's own docs show this endpoint used.
//
// What differs per sport is an EventPropFetchTarget: which sport the usage row
// and log lines are filed under, which Odds API sport key goes in the URL, and
// which markets are requested. NFL_EVENT_PROP_TARGET reproduces the request
// this file has always made, byte for byte; nhl-goal-scorer-odds.ts supplies
// the only other one.
export type EventPropFetchTarget = {
  // The app's own sport key - odds_api_usage_log.sportKey and the credit log line.
  sportKey: string;
  // The Odds API sport key for this game's event URL.
  requestSportKey: (game: OddsGame) => string;
  // The markets to request for this game. A function lets a caller ask only
  // for what the game doesn't carry yet.
  marketKeys: (game: OddsGame) => readonly string[];
  logTag: string;
  // odds_api_usage_log.caller for this target's calls.
  caller: OddsApiCaller;
};

const NFL_EVENT_PROP_TARGET: EventPropFetchTarget = {
  sportKey: NFL_SPORT_KEY,
  requestSportKey: () => NFL_SPORT_KEY,
  marketKeys: () => NFL_PROP_MARKET_KEYS,
  logTag: "[nfl-prop-odds]",
  caller: "nfl-prop-odds",
};

async function fetchOneEventPropOdds(
  game: OddsGame,
  apiKey: string,
  target: EventPropFetchTarget,
  marketKeys: readonly string[]
): Promise<{ bookmakers: OddsGame["bookmakers"] | null; credits: OddsApiCredits | null; ok: boolean; httpStatus: number | null }> {
  const eventId = game.id;
  const requestSportKey = target.requestSportKey(game);
  const url =
    ODDS_API_BASE_URL +
    "/sports/" +
    requestSportKey +
    "/events/" +
    eventId +
    "/odds?apiKey=" +
    apiKey +
    PRICING_BOOKMAKERS_PARAM +
    "&markets=" +
    marketKeys.join(",") +
    "&oddsFormat=american";

  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch (err) {
    console.error(
      target.logTag + " upstream fetch threw",
      JSON.stringify({ eventId, error: err instanceof Error ? err.message : String(err) })
    );
    return { bookmakers: null, credits: null, ok: false, httpStatus: null };
  }

  const credits = readOddsApiCredits(res, { sportKey: target.sportKey, requestSportKey });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "<unreadable body>");
    console.error(
      target.logTag + " upstream fetch failed",
      JSON.stringify({ eventId, status: res.status, statusText: res.statusText, body: bodyText.slice(0, 500) })
    );
    return { bookmakers: null, credits, ok: false, httpStatus: res.status };
  }

  const raw = await res.json();
  return { bookmakers: Array.isArray(raw.bookmakers) ? raw.bookmakers : [], credits, ok: true, httpStatus: res.status };
}

// PlayerPropMarket (bet-line.ts, mirrors schema.prisma's PropMarket enum) ->
// the Odds API market key that carries its Over/Under+point line. TD
// deliberately has no entry: player_anytime_td is one-sided ("Yes" only,
// never a `point` - see this file's header) and has no Over/Under+line
// concept to match a pick's parsed side/point against - it is priced by its
// own one-sided path (resolveAnytimeTdOddsFromGame), not through this map.
// PASS_TDS / PASS_ATTEMPTS / PASS_COMPLETIONS: the day's seed has always bought these markets (NFL_PROP_MARKET_KEYS)
// but nothing priced a pick from them until 2026-12-27. Rush attempts and interceptions are not seeded: they are bought
// per event when a pick needs one (nfl-prop-event-odds.ts).
export const PLAYER_PROP_ODDS_MARKET_KEYS: Partial<Record<PlayerPropMarket, NflPropMarketKey>> = {
  PASS_YDS: "player_pass_yds",
  PASS_TDS: "player_pass_tds",
  PASS_ATTEMPTS: "player_pass_attempts",
  PASS_COMPLETIONS: "player_pass_completions",
  RUSH_YDS: "player_rush_yds",
  REC_YDS: "player_reception_yds",
  RECEPTIONS: "player_receptions",
  RUSH_REC_YDS: "player_rush_reception_yds",
  PASS_RUSH_YDS: "player_pass_rush_yds",
};

// Narrows a parseAnyPlayerProp market to the ones this map prices. An NHL or
// MLB line market has no entry (nothing is fetched for it), so it was never
// priced; this just says so in the type.
export function isNflOddsPropMarket(market: string): market is PlayerPropMarket {
  return market in PLAYER_PROP_ODDS_MARKET_KEYS;
}

// side/point are the Over/Under+line identity; TD (anytime-TD, one-sided "Yes"
// with no line) has neither, so they're optional and ignored for it - every
// other market returns null without both.
export type PlayerPropOddsQuery = {
  playerName: string;
  propMarket: PlayerPropMarket;
  side?: "Over" | "Under";
  point?: number;
};

// Anytime-TD price: player_anytime_td is one-sided ("Yes" only, never a
// point - see this file's header), so the match is player + "Yes", with the
// same first-bookmaker-wins and fuzzy-name policy as the Over/Under markets.
// Team-defense and "No Scorer" outcomes are already excluded by
// normalizePlayerPropLines. Callers must only ask for a genuine anytime-TD
// pick: first-TD / multi-TD / Over-Under-TD are different markets with
// different prices (bulk-picks.ts gates on parseTouchdownProp for that).
export function resolveAnytimeTdOddsFromGame(game: OddsGame, playerName: string): number | null {
  return anytimeTdLine(game, playerName)?.price ?? null;
}

function anytimeTdLine(game: OddsGame, playerName: string): PlayerPropLine | undefined {
  return normalizePlayerPropLines(game).find(
    (l) => l.marketKey === PLAYER_ANYTIME_TD_MARKET_KEY && l.side === "Yes" && isLikelyDuplicateName(l.playerName, playerName)
  );
}

// Pure - matches a bulk-imported player-prop pick's parsed playerName/
// propMarket/side/point against an already-fetched/cached OddsGame's prop
// lines (via normalizePlayerPropLines above), so it's directly testable
// against real captured fixtures with no DB/network. Same "first bookmaker
// that has it wins" policy as findMarketPrice (odds.ts): normalizePlayerPropLines
// iterates game.bookmakers in the game's own array order, so the first line
// in its output that matches marketKey+side+point+player is exactly the
// first bookmaker that carries this exact line - no separate sort needed.
// Player-name matching reuses isLikelyDuplicateName (fuzzy-match.ts), the
// same fuzzy match resolveTouchdownProp (grading.ts) already uses to pair a
// capper's typed name against a real box-score/roster name, rather than a
// new matching strategy. Returns null - same as findMarketPrice - when the
// market has no odds mapping, or no bookmaker has this exact
// player+market+side+point combination (the player isn't offered this
// market, or every offered line is at a different point than the pick's).
// TD is the one exception to the side/point shape: see
// resolveAnytimeTdOddsFromGame.
export function resolvePropOddsFromGame(game: OddsGame, prop: PlayerPropOddsQuery): number | null {
  return resolvePropPointFromGame(game, prop)?.price ?? null;
}

// resolvePropOddsFromGame, with the book the price was read off.
export function resolvePropPointFromGame(game: OddsGame, prop: PlayerPropOddsQuery): { price: number; book: string } | null {
  if (prop.propMarket === "TD") {
    const td = anytimeTdLine(game, prop.playerName);
    return td ? { price: td.price, book: td.bookmakerKey } : null;
  }
  const marketKey = PLAYER_PROP_ODDS_MARKET_KEYS[prop.propMarket];
  if (!marketKey || !prop.side || prop.point === undefined) return null;

  const lines = normalizePlayerPropLines(game);
  const match = lines.find(
    (l) =>
      l.marketKey === marketKey &&
      l.side === prop.side &&
      l.point === prop.point &&
      isLikelyDuplicateName(l.playerName, prop.playerName)
  );
  return match ? { price: match.price, book: match.bookmakerKey } : null;
}

// Async wrapper - resolves the schedule-sourced game to its cached OddsGame
// first (same resolveOddsGame team-pair + closest-commenceTime match
// findMarketPrice uses, exported from odds.ts for exactly this caller), then
// delegates to the pure matcher above. Mirrors findFavoredSide/
// favoredSideFromOddsGame's own resolveOddsGame + pure-function split
// (odds.ts). The entry point bulk-picks.ts's resolveGameAndOdds calls for a
// PLAYER_PROP pick with no explicit odds in its text.
export async function resolvePropOdds(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  prop: PlayerPropOddsQuery,
  getOdds?: OddsLoader
): Promise<number | null> {
  return (await resolvePropPoint(sportKey, game, prop, getOdds))?.price ?? null;
}

export async function resolvePropPoint(
  sportKey: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  prop: PlayerPropOddsQuery,
  getOdds?: OddsLoader
): Promise<{ price: number; book: string } | null> {
  const oddsGame = await resolveOddsGame(sportKey, game, getOdds);
  if (!oddsGame) return null;
  return resolvePropPointFromGame(oddsGame, prop);
}

// Merges freshly-fetched prop-market bookmakers into an existing OddsGame's
// bookmakers array - additive, per bookmaker: a book already present (the
// common case, since the same sportsbooks post game-lines and props) gets
// its prop markets appended; a book that only appears in the props response
// (rare, but not assumed impossible) is added as a new bookmaker entry. A
// market key collision within one bookmaker (shouldn't happen - this is
// only ever called once per event per day) replaces rather than duplicates,
// as a defensive backstop, not the expected path.
export function mergePropBookmakersIntoGame(game: OddsGame, propBookmakers: OddsGame["bookmakers"]): OddsGame {
  const bookmakers = game.bookmakers.map((b) => ({ ...b, markets: [...b.markets] }));

  for (const propBook of propBookmakers) {
    const existing = bookmakers.find((b) => b.key === propBook.key);
    if (!existing) {
      bookmakers.push({ ...propBook, markets: [...propBook.markets] });
      continue;
    }
    for (const propMarket of propBook.markets) {
      const existingIndex = existing.markets.findIndex((m) => m.key === propMarket.key);
      if (existingIndex === -1) existing.markets.push(propMarket);
      else existing.markets[existingIndex] = propMarket;
    }
  }

  return { ...game, bookmakers };
}

export type NflPropFetchSummary = {
  games: OddsGame[];
  eventsFetched: number;
  eventsSkippedCreditGate: number;
  eventsFailed: number;
};

// Orchestrates the whole "fetch + merge props for every not-yet-started NFL
// game" step - called once from getOddsForSportUncached's NFL seed path
// (odds.ts), never a separate poll cycle. `games` must already be filtered
// to not-yet-started events by the caller (same commenceTime > fetchedAt
// filter getOddsForSportUncached already applies to the bulk game-lines
// fetch) - this function does not re-check that itself.
//
// Cost shape worth knowing operationally: unlike the bulk game-lines fetch
// (one flat-cost call per sport regardless of game count), this is metered
// PER EVENT, up to 10 markets × 1 region = up to 10 credits/event - actual
// cost is markets RETURNED, not requested (confirmed live both for the
// original 8-market bundle and again for the 2 combined-category markets
// added 2026-09-17 - see PLAYER_ANYTIME_TD_MARKET_KEY's header), so a game
// where a bookmaker hasn't posted every one of these 10 markets costs less
// than the ceiling. Because OddsSnapshot locks in a
// fresh snapshot every day and NFL slates are often posted a full week
// ahead, a game that hasn't started yet gets its props re-fetched on every
// day's run until kickoff - there is no cross-day "already fetched props
// for this event" memory here. A full week's slate (~16 games) requested
// daily for up to a week before kickoff could cost meaningfully more than
// a single day's worth; this was a deliberate scope decision (building
// that dedup needs real consumption data this table now provides, per the
// reconciled plan's "measure, don't pre-model" principle - see
// docs/odds-expansion-reconciled-plan.md §1) rather than an oversight, but
// it's exactly what the 95% stop-lower-priority gate below exists to catch
// if it runs hotter than expected.
export async function fetchAndMergeNflPropOdds(
  games: OddsGame[],
  apiKey: string
): Promise<NflPropFetchSummary & { fetched: Map<string, OddsGame["bookmakers"]> }> {
  return fetchAndMergeEventPropOdds(games, apiKey, NFL_EVENT_PROP_TARGET);
}

// The loop itself, shared by every sport with an event-level prop fetch: the
// credit gate, one request per game, the merge, and one odds_api_usage_log row
// per call that came back with usage headers. Which games to pass in is the
// caller's decision.
export async function fetchAndMergeEventPropOdds(
  games: OddsGame[],
  apiKey: string,
  target: EventPropFetchTarget
): Promise<NflPropFetchSummary & { fetched: Map<string, OddsGame["bookmakers"]> }> {
  // The raw bookmakers each successful call returned, by event id: what the seeds write back (merged in Postgres,
  // odds-projections.ts mergeOddsEventBookmakers) - never the whole day's games.
  const fetched = new Map<string, OddsGame["bookmakers"]>();
  let result = [...games];
  let eventsFetched = 0;
  let eventsSkippedCreditGate = 0;
  let eventsFailed = 0;

  // Freshest known level, re-checked from each call's own returned credits
  // as the loop proceeds (not re-queried from the DB every iteration) so a
  // threshold crossed mid-batch stops the REST of the batch immediately,
  // not just the next cron run.
  let level = await getLatestCreditUsageLevel();

  for (const game of games) {
    if (level === "stop_lower_priority") {
      eventsSkippedCreditGate++;
      continue;
    }

    const marketKeys = target.marketKeys(game);
    const { bookmakers, credits, ok, httpStatus } = await fetchOneEventPropOdds(game, apiKey, target, marketKeys);
    if (!ok || !bookmakers) {
      eventsFailed++;
      continue;
    }

    result = result.map((g) => (g.id === game.id ? mergePropBookmakersIntoGame(g, bookmakers) : g));
    fetched.set(game.id, bookmakers);
    eventsFetched++;

    if (credits) {
      const { level: newLevel } = await persistOddsApiUsage({
        sportKey: target.sportKey,
        marketsRequested: [...marketKeys],
        eventsRequested: 1,
        credits,
        httpStatus,
        caller: target.caller,
      });
      level = newLevel;
    }
  }

  if (eventsSkippedCreditGate > 0) {
    console.error(
      target.logTag + " skipped events - credit usage >=95%, lower-priority markets paused",
      JSON.stringify({ eventsSkippedCreditGate, eventsFetched, eventsFailed })
    );
  }

  return { games: result, eventsFetched, eventsSkippedCreditGate, eventsFailed, fetched };
}

// Today's games as an event-level prop seed sees them: handed over in memory by the refresh-odds run that just wrote
// the row (input.games - the exact games it wrote), or else read as a ~5 KB summary (readOddsEventSummaries: id,
// teams, start, which market keys the game's books carry) - never the 0.1-1 MB row. A summary game carries its
// market keys on one placeholder book with no outcomes: enough for every "which games, which markets" decision
// (start times, missingNhlEventMarkets), and it is never written back (only fetched bookmakers are). null: no row.
export type PropSeedInput = { games: OddsGame[]; fetchDate: string };
export const SUMMARY_PLACEHOLDER_BOOK = "__summary__";
export async function gamesForPropSeed(
  sportKey: string,
  fetchDate: string,
  input?: PropSeedInput
): Promise<{ games: OddsGame[]; source: "memory" | "summary" } | null> {
  if (input && input.fetchDate === fetchDate) return { games: input.games, source: "memory" };
  const summaries = await readOddsEventSummaries(sportKey, fetchDate);
  if (!summaries) return null;
  return {
    source: "summary",
    games: summaries.map((s) => ({
      id: s.id,
      sportKey: s.sportKey,
      homeTeam: s.homeTeam,
      awayTeam: s.awayTeam,
      commenceTime: s.commenceTime,
      bookmakers: s.marketKeys.length
        ? [{ key: SUMMARY_PLACEHOLDER_BOOK, title: "", markets: s.marketKeys.map((key) => ({ key, outcomes: [] })) }]
        : [],
    })),
  };
}

// The write-back every event-level prop seed ends with: the fetched bookmakers merged into today's row IN Postgres
// (no read of the row), then the explicit invalidation raw SQL owes - without it every cached reader (the import's
// per-game entries, the board projection, getOddsForSport) would keep the pre-enrichment games until the end of the
// ET day. Returns false when the row is gone (nothing written, nothing to invalidate).
export async function writeFetchedPropBookmakers(
  sportKey: string,
  fetchDate: string,
  fetched: Map<string, OddsGame["bookmakers"]>,
  logTag: string
): Promise<boolean> {
  const written = await mergeOddsEventBookmakers(sportKey, fetchDate, fetched);
  if (!written) return false;
  try {
    revalidateTag(cacheKeys.odds(sportKey, fetchDate));
  } catch (err) {
    console.error(
      `[${logTag}] revalidateTag failed - odds write succeeded, cache invalidation did not; TTL backstop will catch up`,
      JSON.stringify({ sportKey, fetchDate, error: err instanceof Error ? err.message : String(err) })
    );
  }
  return true;
}

// "nothing_fetched": games qualified but no call succeeded (credit gate, or every request failed) - nothing is
// written, so nothing is invalidated.
export type NflPropSeedStatus = "seeded" | "no_api_key" | "no_snapshot" | "no_games_to_fetch" | "nothing_fetched";

// True only for the one NflPropSeedStatus where the write below actually
// ran - every other status leaves the row untouched, same reasoning as
// odds.ts's oddsWriteInvalidatesCache / backfillWriteInvalidatesCache for the
// other OddsSnapshot write paths.
export function nflPropWriteInvalidatesCache(status: NflPropSeedStatus): boolean {
  return status === "seeded";
}

// The entry point the refresh-odds cron calls, once, right after its
// existing Promise.all(LIVE_SPORTS.map(seedOddsSnapshot)) bulk seed - same
// cron invocation, not a new poll cycle (see route.ts). That run hands over the
// NFL games it just wrote (input); without them (a re-run that found the row
// already there) the ~5 KB summary is read instead - never the row's data. Only
// adds event-level prop markets on top of what's already stored today, merged in
// Postgres (writeFetchedPropBookmakers), then invalidated.
export async function seedNflPropOddsForToday(input?: PropSeedInput): Promise<NflPropFetchSummary & { status: NflPropSeedStatus }> {
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) {
    console.error("[nfl-prop-odds] no ODDS_API_KEY configured");
    return { games: [], eventsFetched: 0, eventsSkippedCreditGate: 0, eventsFailed: 0, status: "no_api_key" };
  }

  const fetchDate = input?.fetchDate ?? easternDateKey(new Date());
  const day = await gamesForPropSeed(NFL_SPORT_KEY, fetchDate, input);
  if (!day) {
    // The bulk seed step hasn't written today's row yet (off-season, no API
    // key, or its own fetch failed) - nothing to attach props to. Not an
    // error here specifically; the bulk step already reported its own
    // status.
    return { games: [], eventsFetched: 0, eventsSkippedCreditGate: 0, eventsFailed: 0, status: "no_snapshot" };
  }

  // Summary games are placeholders: never handed back as if they were the day's games.
  const games = day.games;
  const shown = (list: OddsGame[]) => (day.source === "memory" ? list : []);
  const now = new Date();
  // Same "never fetch odds for an already-started game" guarantee as the
  // bulk fetch (odds.ts) - a game that kicked off between the bulk seed and
  // this step (both run in the same cron invocation, so this window is
  // seconds, not minutes, but the guard costs nothing and matches the rest
  // of this file's behavior exactly).
  const notStarted = games.filter((g) => new Date(g.commenceTime) > now);
  if (notStarted.length === 0) {
    return { games: shown(games), eventsFetched: 0, eventsSkippedCreditGate: 0, eventsFailed: 0, status: "no_games_to_fetch" };
  }

  const { fetched, ...summary } = await fetchAndMergeNflPropOdds(notStarted, apiKey);
  if (fetched.size === 0) return { ...summary, games: shown(games), status: "nothing_fetched" };

  // Only the fetched bookmakers go back, merged into their games in Postgres: already-started games and every
  // untouched book / market stay exactly as stored. Its own invalidation of the SAME key seedOddsSnapshot just
  // invalidated (this is the row's second write in the run): without it a read between the two writes would keep the
  // pre-enrichment games cached all day (writeFetchedPropBookmakers).
  if (!(await writeFetchedPropBookmakers(NFL_SPORT_KEY, fetchDate, fetched, "seedNflPropOddsForToday"))) {
    return { ...summary, games: [], status: "no_snapshot" };
  }
  const enrichedById = new Map(summary.games.map((g) => [g.id, g]));
  const merged = games.map((g) => enrichedById.get(g.id) ?? g);

  console.log(
    "[nfl-prop-odds] seeded",
    JSON.stringify({
      fetchDate,
      eventsConsidered: notStarted.length,
      eventsFetched: summary.eventsFetched,
      eventsSkippedCreditGate: summary.eventsSkippedCreditGate,
      eventsFailed: summary.eventsFailed,
    })
  );

  return { ...summary, games: shown(merged), status: "seeded" };
}
