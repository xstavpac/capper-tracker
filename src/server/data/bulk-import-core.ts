// Catalog-import pipeline, callable with an explicit userId (no session). The "use server"
// actions in actions/bulk-picks.ts are thin requireUser() wrappers over these; this file is
// deliberately NOT a server-action module, so none of it is client-callable.

import { revalidatePath, revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";
import { importRowCapError } from "@/lib/import-limits";
import { insertPicksDeduped, sportKeyForName, type DedupInsertResult, type DedupPickRow } from "@/server/data/pick-dedup";
import { getCapperRoster, revalidateCapperRoster } from "@/server/data/capper-roster";
import {
  resolveGameForNickname,
  resolveGameForTeams,
  findMarketPricePoint,
  findMarketSpreadLine,
  findMarketSpreadConsensus,
  findMarketTotalLine,
  findFavoredSide,
  createRequestOddsLoader,
  declareOddsNicknames,
  pastSnapshotDateFor,
  isInProgressAt,
  type OddsLoader,
  type ScheduleCandidateResult,
  type ScoreGame,
  type TokenDayMatch,
  LIVE_SPORTS,
  RESOLVABLE_SPORT_KEYS,
} from "@/server/data/odds";
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";
import { teamAfterLeadingMatchup } from "@/lib/leading-matchup";
import { decideLeague, leagueCodeIn, lineFit, lineMatchesExactly, type LeagueCandidate, type LeagueFitBet, type PostedLines } from "@/lib/league-line-fit";
import { leagueCounterpart } from "@/lib/league-counterpart";
import { decideNamesake, namesakeFit, namesakeSchools, renameSchoolInText, type NamesakeCandidate } from "@/lib/namesake-schools";
import { slashOpponentMismatch } from "@/lib/slash-matchup";
import { flipSpreadSignInText, signDoubtNote, signSlipNote, spreadSignVerdict, textNamesTeam } from "@/lib/spread-sign-check";
import type { AmbiguousOption } from "@/lib/parse-catalog";
import { namedPickDay, tokenRequestDay, type LineRejectReason, type TokenDayRule } from "@/lib/ingest-line-outcome";
import { resolvePropPoint, isNflOddsPropMarket } from "@/server/data/nfl-prop-odds";
import { resolveAnytimeGoalPoint } from "@/server/data/nhl-goal-scorer-odds";
import { NHL_SPORT_KEY, findNhlPeriodPrice, findNhlThreeWayPrice, nhlPeriodMarketKey, type NhlPeriodBet } from "@/server/data/nhl-event-odds";
import { findTeamTotalPrice, teamTotalMarkets } from "@/server/data/team-total-odds";
import { findAltLinePoint } from "@/server/data/alt-line-odds";
import { findNbaPropPrice, NBA_SPORT_KEY } from "@/server/data/nba-prop-odds";
import { findNflPropPrice, isNflPricedPropMarket, NFL_SPORT_KEY } from "@/server/data/nfl-prop-event-odds";
import { resolvePickPrice, postedOddsCapture, unpricedReasonFor, type OddsNullReason, type PickOddsSource, type PostedOddsCapture } from "@/lib/odds-source";
import { createPricingOddsLoader, type PricingOddsLoader } from "@/server/data/fresh-odds";
import { evImportFields } from "@/server/data/ev-check";
import type { EvImportFields } from "@/lib/ev-stamp";
import { extractLine, importLine, parsePlayerPropLine, parseAnyPlayerProp, isAnytimeTdPick, totalSideFromText } from "@/lib/bet-line";
import { nhlAnytimeGoalSide } from "@/lib/nhl-prop";
import { normalizeNbaNPlus, parseNbaProp } from "@/lib/nba-prop";
import { threeWayWording } from "@/lib/nhl-three-way";
import { isInvalidOdds } from "@/lib/pick-validation";
import { isFarFutureGame, farFutureWarning } from "@/lib/far-future-game";
import { TEAM_NICKNAME_CANONICAL, stripTeamNamesFromPlayerName, isMaxStake, findTeamNicknames, feedTeamNicknames } from "@/lib/parse-catalog";
import { sideForNickname, teamNamesMatch } from "@/lib/team-name-match";
import { NCAAB_LISTED_TEAMS } from "@/lib/college-teams";
import { normalizeName } from "@/lib/fuzzy-match";
import { pickCategory } from "@/server/data/stats";
import { MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";
import {
  computeDuplicateFlags,
  dedupCategory,
  isComparableBet,
  type ResolvedDupCandidate,
  type DuplicateFlag,
} from "@/lib/duplicate-pick-detection";
import {
  EXISTING_PICK_SELECT,
  dbDuplicateLabel,
  existingPicksWhere,
  sportIdsByLowerName,
  type DbDupCandidate,
} from "@/server/data/duplicate-db-match";
import { recordImportSkippedLines, type SkippedLineEntry } from "@/server/data/import-skipped-lines";
import { recordImportRun } from "@/server/data/import-runs";
import { fanOutImportedPicks } from "@/server/data/pick-recipients";
import type { Period } from "@prisma/client";
import type { SingleBetType } from "@/lib/mlp";
import { MMA_PICK_GATED_KEY as MMA_SPORT_KEY } from "@/lib/final-pick-gate";

// A single game's pick. An MLP is never an item here: it is imported whole by importMlpsForUser (mlp-import.ts).
export type BulkImportItem = {
  capperName: string;
  sportName: string;
  description: string;
  betType: SingleBetType;
  odds: number;
  hasExplicitOdds: boolean;
  totalSide?: "over" | "under";
  teamNicknames: string[];
  units: number;
  period: Period;
  // Set only once the client has shown the user the auto-filled total line
  // (see previewMissingTotalLines) and they've confirmed it - never set for
  // a TOTAL pick that already has a real, valid number in its own text, and
  // never trusted server-side unless the pick's own text genuinely has no
  // parseable number (see bulkImportPicksAction).
  inferredLine?: number;
  // 1 or 2, from the pick's own "Game 2"/"G2"/... text (see parse-catalog.ts's
  // gameNumber extraction), or a user's choice on a previously-flagged
  // doubleheader pick. Null for every pick with no such signal - resolution
  // then falls back to PR #105's existing doubleheader flag (never guesses).
  gameNumber: 1 | 2 | null;
  // The pick's exact pasted line, for the import skipped-line log - and, under the bot API's day rule only, for the
  // day or date it names (resolveGameAndOdds). Falls back to `description` when absent.
  raw?: string;
  // The review screen's explicit "Import anyway" on a pick it flagged as a
  // possible duplicate. Without it the server refuses a duplicate, whatever
  // the client did or did not flag (see insertPicksDeduped).
  overrideDuplicate?: boolean;
  // The review screen's explicit "Yes, this game" on a pick whose matched game is past its sport's far-future threshold
  // (lib/far-future-game.ts). Without it an import that holds far-future picks (holdFarFuture) does not save one.
  // The same yes lets through a pick held for its league (leagueHold) or its slash matchup (opponentHold).
  confirmFarFuture?: boolean;
} & LeagueSignals;

// What the import's league check (resolveGameAndOdds, league-line-fit.ts) reads besides the line: see ParsedPick.
//   sportExplicit: a section header named the league.  leagueHint: a code the parser read past (a "cbb" quarter).
//   leagueChosen: a person picked the league - never second-guessed.
export type LeagueSignals = { sportExplicit?: boolean; leagueHint?: string; leagueChosen?: boolean };

// A pick the user (or the default) excluded as a possible duplicate. These
// never reach the resolution loop, so the client reports them for the
// skipped-line log alongside the picks that do.
export type SkippedDuplicateItem = { capperName: string; sportName: string; raw: string };

// What importPicksForUser's onItemOutcome reports for one item (the bot API's per-pick results).
export type ImportItemOutcome =
  | { status: "inserted"; pickId: string; row: DedupPickRow; gameMatched: boolean }
  | {
      status: "refused";
      reason: Extract<LineRejectReason, "no_game_found" | "doubleheader_final" | "game_already_final" | "invalid_odds" | "total_without_line" | "duplicate" | "pick_limit" | "error">;
      detail?: string;
    };

export type BulkImportResult =
  | {
      success: true;
      imported: number;
      skipped: number;
      errors: string[];
      unmatchedGames: string[];
      // A doubleheader (MLB confirms it) whose every leg was already final
      // when this pick was resolved - the earliest-not-final default
      // (pickBestScheduleCandidate) had nothing left to fall back to, so
      // this genuinely needs manual entry, not a "double-check the matchup"
      // schedule-mismatch message. Disjoint from unmatchedGames.
      doubleheaderBothFinal: string[];
      // Picks the server-side duplicate check refused: already logged for this
      // capper and game (or sent twice in this import) with no "Import anyway"
      // on them. Not inserted.
      duplicatesSkipped: string[];
      // holdFarFuture only: picks matched to a game past its sport's far-future threshold with no confirmFarFuture on
      // them. Not inserted ("<capper> - <pick>: <warning>").
      farFutureHeld: string[];
      // The indexes in the request's items of the farFutureHeld picks; absent when none were held.
      farFutureHeldIndexes?: number[];
      // holdFarFuture only: picks the league check held (resolveGameAndOdds' leagueHold) - the line did not settle which
      // league's game it is on ("<capper> - <pick>: <why>"). Not inserted. leagueHeldItems: their item indexes and the
      // question to ask (absent when none were held).
      leagueHeld: string[];
      leagueHeldItems?: { index: number; key: string; options: AmbiguousOption[] }[];
      // Picks inserted against a game already in progress (Pick.enteredLive), for the result's "Live entry" marker.
      enteredLive: string[];
      // Set only when the ENTIRE batch was rejected by the Free-plan pick
      // limit (never a partial import) - distinct from `errors`, which is
      // per-item failures unrelated to billing (bad data, unresolved game,
      // etc). See createPicksWithEntitlementCheck.
      pickLimitBlocked?: { message: string; remaining: number };
      // Recipient copies that could not be delivered (pick-recipients.ts). The import itself succeeded; this is only
      // here so a caller can record it (the Telegram batch row does). Absent when nothing failed.
      recipientsFailed?: number;
    }
  | { success: false; error: string };

export type ResolvableItem = {
  sportName: string;
  betType: SingleBetType;
  hasExplicitOdds: boolean;
  odds: number;
  totalSide?: "over" | "under";
  teamNicknames: string[];
  description: string;
  gameNumber: 1 | 2 | null;
  // Both feed the market-price lookup only (see findMarketPrice): the feed's
  // h2h/spreads/totals price a full-game bet at one exact line, so a pick on
  // any other period, or with no period sent at all, gets no feed price.
  period?: Period;
  inferredLine?: number;
  // The pick's exact line. Read for matching only under the bot API's day rule (a day or date the line names, e.g.
  // "Thu" or "11/27", which the description may have dropped); ignored everywhere else. The league check reads its
  // league code ("cbb", "ncaaf").
  raw?: string;
} & LeagueSignals;

// Tells the request's odds loader every team these items name, per sport, before any of them resolves - so its one
// read per (sport, day) carries every game they can match (odds.ts createRequestOddsLoader). Call it as soon as the
// items are known; a game it misses is still priced, through a labelled fallback read.
export function declareImportItems(getOdds: OddsLoader, items: Pick<ResolvableItem, "sportName" | "teamNicknames">[]): void {
  const bySport = new Map<string, string[][]>();
  for (const item of items) {
    const sportKey = LIVE_SPORTS.find((s) => s.label.toUpperCase() === item.sportName.toUpperCase())?.key;
    if (!sportKey) continue;
    bySport.set(sportKey, [...(bySport.get(sportKey) ?? []), canonicalNicknames(item)]);
  }
  for (const [sportKey, sets] of bySport) declareOddsNicknames(getOdds, sportKey, sets);
}

// Of a two-team line's nicknames, the one its bet text names (the parenthetical opponent has been cut from it), or null
// when the text names both or neither. Whole words, so "iowa" is not found inside "iowa state".
//
// The nicknames are canonical (TEAM_NICKNAME_CANONICAL), so a college team is its full feed name ("penn state nittany
// lions", "pennsylvania quakers"), which the bet text rarely spells out: "Penn State ML (vs Saint Joseph's)" and "Penn
// Quakers ML (vs American Eagles 12/22)" named neither, so the pick kept no side, was left at the -110 default and got
// no Fav/Dog category (2026-12-22). When the plain text test finds no team and sportName is given, the bet text is read
// again with the parser's own team lists (teamsNamedIn), the same ones that found the two teams in the first place,
// and a nickname counts as named when one of those readings is that team. Still exactly one or nothing.
export function leadNickname(description: string, nicknames: string[], sportName?: string): string | null {
  const words = (s: string) => " " + s.toLowerCase().replace(/[^a-z0-9&']+/g, " ").trim() + " ";
  const namedIn = (phrase: string) => {
    const text = words(phrase);
    return nicknames.filter((n) => {
      const key = words(n);
      if (!text.includes(key)) return false;
      // A shorter name found only inside the other nickname's match does not count: "arizona" inside "arizona state".
      // Inside means whole words - "nets" only shares letters with "hornets", so "Nets vs Hornets ML" names both teams
      // (it used to drop the Nets and save a Hornets side).
      let rest = text;
      for (const o of nicknames) {
        const longer = words(o);
        if (o === n || longer.length <= key.length || !longer.includes(key)) continue;
        rest = rest.replace(new RegExp("(?<= )" + longer.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?= )", "g"), "#");
      }
      return rest.includes(key);
    });
  };
  // A line that opens with the matchup and then names its team ("Pistons @ Thunder Thunder -1.5", 2026-12-23 Daily Ref):
  // the team after the matchup is the side (lib/leading-matchup.ts). Any other text naming both: no side.
  const afterMatchup = teamAfterLeadingMatchup(description, namedIn);
  if (afterMatchup) return afterMatchup;
  const named = namedIn(description);
  if (named.length === 1) return named[0];
  if (named.length > 1 || !sportName) return null;
  const sportKey = LIVE_SPORTS.find((s) => s.label.toUpperCase() === sportName.toUpperCase())?.key;
  const readings = teamsNamedIn(description, sportName);
  const viaLists = nicknames.filter((n) => readings.some((r) => teamNamesMatch(r, n, sportKey)));
  return viaLists.length === 1 ? viaLists[0] : null;
}

// The teams a piece of bet text names, read with parseCatalog's static team lists and canonicalized the way
// canonicalNicknames does: the league's own phrases, and for a college league the school keys (NCAAF_SCHOOLS) and the
// Division I list (college-teams.ts, every spelling a capper types: "Penn", "Penn Quakers", "American"). Pure and
// static - no feed, no network, no database. The NCAAF feed's FCS-only teams are not here; those lines keep the
// plain text test.
export function teamsNamedIn(text: string, sportName: string): string[] {
  const sport = sportName.toUpperCase();
  const college = sport === "NCAAB" || sport === "NCAAF";
  const found = [
    ...findTeamNicknames(text, sport),
    ...(college && sport !== "NCAAF" ? findTeamNicknames(text, "NCAAF") : []),
    ...(college ? feedTeamNicknames(text, NCAAB_LISTED_TEAMS) ?? [] : []),
  ];
  return [...new Set(found.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n))];
}

// How long a line with no matching game waits before its one second look.
export const UNMATCHED_RETRY_DELAY_MS = 1000;

// Leagues where the same two teams meet on consecutive days (a series), so a date one day off can name another game.
const SERIES_SPORT_KEYS = new Set(["baseball_mlb", "baseball_kbo", "baseball_npb", "icehockey_nhl"]);

// day: the day rule (odds.ts resolveTokenDayGameFromFeeds) - the one game-matching rule for every entry path.
async function lookupGame(
  liveSportKey: string,
  nicknames: string[],
  gameNumber: 1 | 2 | null,
  getOdds: OddsLoader,
  day: TokenDayMatch,
  referenceTime: Date,
  description?: string
): Promise<ScheduleCandidateResult> {
  if (nicknames.length >= 2) {
    const sportLabel = LIVE_SPORTS.find((s) => s.key === liveSportKey)?.label;
    // Both teams named: a named day one off still finds their game (a card's date, 2026-12-19 Porter PICKS: "12/20" on
    // Dec 19 games). Not in the series sports, where the same two teams play on back-to-back days.
    const twoTeamDay = day.namedDay && !SERIES_SPORT_KEYS.has(liveSportKey) ? { ...day, namedDayTolerance: 1 } : day;
    const both = await resolveGameForTeams(liveSportKey, nicknames[0], nicknames[1], { gameNumber, getOdds, day: twoTeamDay, referenceTime });
    if (both.game || !description) return both;
    // No game between the two: the opponent may be the reader's mistake (2026-12-20 SENSEI Sam: "New York Giants ML (vs
    // Dallas Cowboys)" and "Dallas Cowboys +6.5 (vs New York Giants)", two picks on one card read as each other's
    // opponent). The team the bet text names stands, on its game that day only - never a later one.
    const lead = leadNickname(description, nicknames, sportLabel);
    if (!lead) return both;
    const own = await resolveGameForNickname(liveSportKey, lead, { gameNumber, getOdds, day: twoTeamDay, referenceTime });
    const target = twoTeamDay.namedDay ?? twoTeamDay.requestDay;
    const tolerance = twoTeamDay.namedDay ? (twoTeamDay.namedDayTolerance ?? 0) : 0;
    const onDay = own.game && Math.abs(Date.parse(easternDateKey(new Date(own.game.commenceTime))) - Date.parse(target)) <= tolerance * 86400000;
    if (!onDay) return both;
    console.log("[lookupGame] opponent not in a game with the team; matched the team's own game", JSON.stringify({ description, nicknames, lead, game: own.game?.id }));
    return own;
  }
  if (nicknames.length === 1) return resolveGameForNickname(liveSportKey, nicknames[0], { gameNumber, getOdds, day, referenceTime });
  return Promise.resolve({ game: null, doubleheaderBothLegsFinal: false });
}

// Shared by the real import (bulkImportPicksAction) and the read-only preview
// enrichment (previewBulkImportOdds) below - only attempts resolution for
// sports with a real score source wired up (see RESOLVABLE_SPORT_KEYS),
// otherwise every pick in an unsupported sport would spuriously get flagged
// as unmatched when resolution was never actually possible for it.
//
// IMPORTANT: homeTeam/awayTeam/gameTime below are only ever meaningful when
// `matched` is true. bulkImportPicksAction must not persist a Pick using
// these fields when matched is false - they're return-shape placeholders,
// not usable data (previously this fell back to dumping the raw bet text
// into homeTeam and "-" into awayTeam, which silently created picks that
// could never be graded or re-matched, since the real opponent was never
// captured anywhere on the row - see the Porter PICKS/Cardinals incident).
//
// getOdds is the calling action's one createRequestOddsLoader(): every line in
// the request shares it, so each sport's OddsSnapshot is read at most once per
// request however many lines (and lookups per line) need it.
//
// retryOnMiss: a line with no matching game waits 1 s and looks once more
// (below). That is right for the callers that resolve every line concurrently -
// the waits overlap, so a paste costs 1 s at most. The pick import turns it off
// and does one retry for the whole batch instead (see bulkImportPicksAction).
//
// altLines: a full-game SPREAD or TOTAL at a line the snapshot doesn't carry
// may buy the event's alternate market from the Odds API (alt-line-odds.ts -
// once per event and market per day, bounded wait). On for the import and for
// the preview that shows what the import will store; off for the callers that
// only want the matched game.
//
// buyPropOdds: an NBA player prop with no price of its own may buy its event's prop market from the Odds API
// (nba-prop-odds.ts - once per event and market per 2 h, bounded wait), an NHL 3-way moneyline on a later day's game
// its event's h2h_3_way market the same way (nhl-event-odds.ts), and a team total its event's team_totals market
// (team-total-odds.ts), and an NFL or NBA prop listed at another number its market's alternate ladder (nfl-prop-event-odds.ts,
// nba-prop-odds.ts), as well as an NFL stat the day's snapshot doesn't carry its main market. On for exactly the callers
// that turn on altLines; off for the callers that only want the matched game.
//
// Every caller matches by the day rule (odds.ts resolveTokenDayGameFromFeeds): the team's game on the day the line
// names, else on the Eastern day it arrived (upcoming, live or final), else its next game. dayRule (the bot API's
// ingest) fixes that arrival day to the request's; every other caller uses the Eastern day of now.
//
// realTimeIngest: the line comes from a Telegram message imported as it arrives (telegram-ingest.ts, and the review
// rows it resolves at the same moment). When its game is already FINAL then, finalHold is set (the import holds the
// pick for review instead of logging it) - unless the line names both teams and they are that game's teams. A line
// naming a team whose game today is already final while it matched some other game is held too, re-targeted to
// today's final (the best match). Every other caller logs a finished game like any other.
//
// forceGame: skip matching and price the pick on this game (a review row's candidate chip). Not a lookup.
//
// leagueCheck (default on; off with forceGame): before matching, a pick on a name two leagues share (a school that
// plays football and basketball, or a city the NFL and the NBA both play in) is checked against each league's game and
// posted line (checkPickLeague, league-line-fit.ts). It may move the pick to the other league (`league` says which, with
// the nicknames to match there) or hold it for review (leagueHold). A slash matchup whose written opponent is not the
// matched game's opponent is held too (opponentHold). Callers build the row from `league`, not the item's own sport.
export async function resolveGameAndOdds(
  item: ResolvableItem,
  getOdds: OddsLoader,
  opts: ResolveOptions & { leagueCheck?: boolean; namesakeCheck?: boolean } = {}
): Promise<GameResolution & { league: { sportName: string; teamNicknames: string[]; description?: string }; leagueHold: LeagueHold | null; opponentHold: boolean }> {
  let effective = item;
  let leagueHold: LeagueHold | null = null;
  if (opts.leagueCheck !== false && !opts.forceGame) {
    const check = await checkPickLeague(item, getOdds, opts.dayRule);
    if (check.kind === "switch") {
      effective = { ...item, sportName: check.sportName, teamNicknames: check.teamNicknames };
      console.log("[league-check] moved", JSON.stringify({ from: item.sportName, to: check.sportName, reason: check.reason, raw: item.raw ?? item.description }));
    } else if (check.kind === "review") {
      leagueHold = check.hold;
      console.log("[league-check] held", JSON.stringify({ sport: item.sportName, reason: check.hold.reason, raw: item.raw ?? item.description }));
    }
  }
  // A school named by a place two Division I schools share ("Charleston" / "Charleston Southern"): when the named one
  // has no game on the pick's day and exactly one namesake does, at the pick's line, the pick is on the namesake's game
  // (checkNamesakeSchool). Before matching, so nothing is priced or bought for the wrong game.
  if (opts.namesakeCheck !== false && !opts.forceGame) {
    const namesake = await checkNamesakeSchool(effective, getOdds, opts.dayRule, opts.realTimeIngest === true);
    if (namesake) {
      console.log("[namesake-check] moved", JSON.stringify({ from: effective.teamNicknames, to: namesake.nickname, reason: namesake.reason, raw: item.raw ?? item.description }));
      effective = { ...effective, teamNicknames: [namesake.nickname], description: namesake.description };
    }
  }
  const r = await resolveInLeague(effective, getOdds, opts);
  // A slash matchup with one team recognized: the matched game's other team must be the one written.
  let opponentHold = false;
  const nicknames = canonicalNicknames(effective);
  if (!opts.forceGame && r.matched && nicknames.length === 1) {
    const side = sideForNickname({ homeTeam: r.homeTeam, awayTeam: r.awayTeam }, nicknames[0], sportKeyFor(effective.sportName));
    if (side) {
      const [picked, opponent] = side === "HOME" ? [r.homeTeam, r.awayTeam] : [r.awayTeam, r.homeTeam];
      opponentHold = slashOpponentMismatch(item.raw ?? item.description, picked, opponent);
    }
  }
  return {
    ...r,
    // description: the bet text the row stores when it is not the item's own - a namesake rename, or the wrong-sign
    // check's corrected spread (r.signFix), which is what the pick was priced at.
    league: {
      sportName: effective.sportName,
      teamNicknames: effective.teamNicknames,
      ...((r.signFix?.description ?? effective.description) !== item.description ? { description: r.signFix?.description ?? effective.description } : {}),
    },
    leagueHold,
    opponentHold,
  };
}

// A pick held for its league: the review question (AMBIGUOUS_TEAM) - its key, the two leagues as choices, and why.
export type LeagueHold = { key: string; options: AmbiguousOption[]; reason: string };

const sportKeyFor = (sportName: string) => LIVE_SPORTS.find((s) => s.label.toUpperCase() === sportName.toUpperCase())?.key;

type LeagueCheck =
  | { kind: "keep" }
  | { kind: "switch"; sportName: string; teamNicknames: string[]; reason: string }
  | { kind: "review"; hold: LeagueHold };

// The league check (see resolveGameAndOdds). Candidates: the team's game in each league by the same day rule as the
// pick (live and final games included), the other league's only through the day after the arrival (or named) day - a
// game a week out is not what the line is about. Reads only what matching already reads: the request's odds loader
// (cached board lists and event reads); no extra database read.
export async function checkPickLeague(item: ResolvableItem, getOdds: OddsLoader, dayRule?: TokenDayRule): Promise<LeagueCheck> {
  if (item.leagueChosen || item.betType === "PLAYER_PROP" || item.betType === "NRFI") return { kind: "keep" };
  const raw = item.raw ?? item.description;
  const counterpart = leagueCounterpart({ sportName: item.sportName.toUpperCase(), teamNicknames: item.teamNicknames, raw });
  if (!counterpart) return { kind: "keep" };
  const current = counterpart.current.sport;
  const paired = counterpart.paired.sport;
  const named = item.leagueHint ?? (item.sportExplicit ? current : leagueCodeIn(raw));
  const code = named === current || named === paired ? named : null;
  const bet: LeagueFitBet = {
    betType: item.betType,
    period: item.period ?? "FULL_GAME",
    line: importLine(item.betType, item.description) ?? item.inferredLine ?? null,
  };

  const at = new Date();
  const requestDay = dayRule?.requestDay ?? tokenRequestDay(at);
  const dayMatch: TokenDayMatch = { requestDay, namedDay: namedPickDay(raw, requestDay) };
  const lastPairedDay = addDaysToDateKey(dayMatch.namedDay ?? requestDay, 1);
  const legs = [
    { sport: current, nicknames: canonicalNicknames(item), windowed: false },
    { sport: paired, nicknames: counterpart.pairedNicknames, windowed: true },
  ];
  const candidates: LeagueCandidate[] = await Promise.all(
    legs.map(async (leg): Promise<LeagueCandidate> => {
      const sportKey = sportKeyFor(leg.sport);
      if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) return { sport: leg.sport, hasGame: false, fit: "unknown" };
      const { game } = await lookupGame(sportKey, leg.nicknames, item.gameNumber, getOdds, dayMatch, at, item.description).catch(() => ({ game: null }));
      if (!game || (leg.windowed && easternDateKey(new Date(game.commenceTime)) > lastPairedDay)) return { sport: leg.sport, hasGame: false, fit: "unknown" };
      const posted = await postedLinesFor(sportKey, game, leg.nicknames, bet, getOdds).catch(() => null);
      return {
        sport: leg.sport,
        hasGame: true,
        fit: lineFit(leg.sport, bet, posted),
        exact: lineMatchesExactly(bet, posted),
        ...(dayMatch.namedDay ? { onNamedDay: easternDateKey(new Date(game.commenceTime)) === dayMatch.namedDay } : {}),
        ...(leg.nicknames.length >= 2 ? { bothTeams: true } : {}),
      };
    })
  );
  const decision = decideLeague(current, code, candidates, bet);
  if (decision.kind === "keep") return decision;
  if (decision.kind === "switch") {
    const teamNicknames = decision.sport === paired ? counterpart.pairedNicknames : item.teamNicknames;
    return { kind: "switch", sportName: decision.sport, teamNicknames, reason: decision.reason };
  }
  return { kind: "review", hold: { key: counterpart.key, options: [counterpart.current, counterpart.paired], reason: decision.reason } };
}

// The namesake check (see resolveGameAndOdds, lib/namesake-schools.ts). Only for a college spread or total on the full
// game naming one school, and it looks no further than that school's own game unless the school has no game on the
// pick's day. Then each namesake's game is found by the same day rule, and only the ones on that day have their posted
// line read. Reads only what matching already reads (the request's odds loader: the cached board list, and one game's
// full odds per namesake playing that day); no other database read. null: keep the pick as it is.
export async function checkNamesakeSchool(
  item: ResolvableItem,
  getOdds: OddsLoader,
  dayRule?: TokenDayRule,
  realTimeIngest = false
): Promise<{ nickname: string; description: string; reason: string } | null> {
  const sport = item.sportName.toUpperCase();
  if (sport !== "NCAAB" && sport !== "NCAAF") return null;
  if (item.period !== undefined && item.period !== "FULL_GAME") return null;
  if (item.betType !== "SPREAD" && item.betType !== "TOTAL") return null;
  const nicknames = canonicalNicknames(item);
  if (nicknames.length !== 1) return null;
  const namesakes = namesakeSchools(nicknames[0], sport);
  if (namesakes.length === 0) return null;
  const sportKey = sportKeyFor(sport);
  if (!sportKey || !RESOLVABLE_SPORT_KEYS.includes(sportKey)) return null;
  const bet: LeagueFitBet = { betType: item.betType, period: "FULL_GAME", line: importLine(item.betType, item.description) ?? item.inferredLine ?? null };
  if (bet.line === null) return null;

  const at = new Date();
  const requestDay = dayRule?.requestDay ?? tokenRequestDay(at);
  const dayMatch: TokenDayMatch = { requestDay, namedDay: namedPickDay(item.raw ?? item.description, requestDay) };
  const target = dayMatch.namedDay ?? requestDay;
  type Looked = { candidate: NamesakeCandidate; game: ScoreGame | null };
  const look = async (nickname: string): Promise<Looked> => {
    const { game } = await lookupGame(sportKey, [nickname], item.gameNumber, getOdds, dayMatch, at).catch(() => ({ game: null }));
    if (!game) return { candidate: { nickname, hasGame: false, onDay: false, playable: false, fit: "unknown", exact: false }, game: null };
    const onDay = easternDateKey(new Date(game.commenceTime)) === target;
    const playable = !(realTimeIngest && game.status === "final") && game.status !== "postponed" && game.status !== "cancelled";
    return { candidate: { nickname, hasGame: true, onDay, playable, fit: "unknown", exact: false }, game };
  };
  const withLines = async ({ candidate, game }: Looked): Promise<NamesakeCandidate> => {
    if (!game) return candidate;
    const posted = await postedLinesFor(sportKey, game, [candidate.nickname], bet, getOdds).catch(() => null);
    return { ...candidate, ...namesakeFit(bet, sport, posted) };
  };

  const own = await look(nicknames[0]);
  // The common case: the named school plays that day. Nothing else is looked at.
  if (own.candidate.hasGame && own.candidate.onDay) return null;
  // Only a namesake playing that day has its posted line read.
  const others = await Promise.all(namesakes.map((n) => look(n).then((l) => (l.candidate.onDay ? withLines(l) : l.candidate))));
  if (!others.some((o) => o.onDay && o.playable && o.fit === "fit")) return null;
  // The named school's own later game: only to see whether it posts the pick's exact number.
  const decision = decideNamesake(bet, await withLines(own), others);
  if (decision.kind === "keep") return null;
  return { nickname: decision.nickname, description: renameSchoolInText(item.description, nicknames[0], decision.nickname), reason: decision.reason };
}

// A matched game's posted full-game line for this bet (the number under its game tile), or null when the bet has no
// posted line to compare (a moneyline, a half, a quarter, a team total).
async function postedLinesFor(
  sportKey: string,
  game: ScoreGame,
  nicknames: string[],
  bet: LeagueFitBet,
  getOdds: OddsLoader
): Promise<PostedLines | null> {
  if (bet.period !== "FULL_GAME" || bet.line === null) return null;
  if (bet.betType === "TOTAL") return { spread: null, spreadMagnitude: null, total: await findMarketTotalLine(sportKey, game, "over", getOdds) };
  if (bet.betType !== "SPREAD") return null;
  const side = nicknames.length === 1 ? sideForNickname(game, nicknames[0], sportKey) : null;
  if (side) return { spread: await findMarketSpreadLine(sportKey, game, side === "HOME" ? "home" : "away", getOdds), spreadMagnitude: null, total: null };
  return { spread: null, spreadMagnitude: await findMarketSpreadLine(sportKey, game, "home", getOdds), total: null };
}

type ResolveOptions = {
  retryOnMiss?: boolean;
  altLines?: boolean;
  buyPropOdds?: boolean;
  pricing?: PricingOddsLoader;
  realTimeIngest?: boolean;
  dayRule?: TokenDayRule;
  forceGame?: ScoreGame;
  // The wrong-sign check on a full-game spread (lib/spread-sign-check.ts). Default on; off for a parlay leg (bulk-picks
  // resolveLegAndOdds, mlp-import), whose written number is a label the leg path re-reads from the market itself.
  signCheck?: boolean;
};
type GameResolution = Awaited<ReturnType<typeof resolveInLeague>>;

// resolveGameAndOdds for the item's own league: matching and pricing, no league check.
async function resolveInLeague(
  postedItem: ResolvableItem,
  getOdds: OddsLoader,
  {
    retryOnMiss = true,
    altLines = false,
    buyPropOdds = false,
    pricing,
    realTimeIngest = false,
    dayRule,
    forceGame,
    signCheck = true,
  }: ResolveOptions = {}
): Promise<{
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  odds: number;
  // Where `odds` came from - stored on Pick.oddsSource (see lib/odds-source.ts).
  oddsSource: PickOddsSource;
  // The posted-odds capture stored with it (lib/odds-source.ts postedOddsCapture) - decided here, once, from the same facts.
  posted: PostedOddsCapture;
  resolvable: boolean; // sport has a real score source wired up at all
  matched: boolean; // and a specific game was actually found in it
  // Which side of homeTeam/awayTeam this pick is actually on, captured once
  // here (see schema.prisma's Pick.pickedSide comment) rather than re-derived
  // from betDetail text at grading time. Deliberately MORE conservative than
  // the odds-lookup `side` below: only set for a single-nickname ML/SPREAD/
  // TEAM_TOTAL pick, and only when exactly one of home/away ends with that
  // nickname - a same-mascot NCAAF matchup (Clemson Tigers @ LSU Tigers)
  // makes both true at once, and there's no way to tell them apart from a
  // bare nickname alone, so this stays null rather than guessing. TEAM_TOTAL
  // needs this exactly as much as ML/SPREAD does - gradePick's TEAM_TOTAL
  // branch reads the SAME pickedHome/pickedAway they do, so without this a
  // team-total pick would only ever get the weaker mascot/school text-match
  // fallback at grading time, never the authoritative side captured here.
  // "DRAW" only for a 3-way (period REGULATION) moneyline on the draw.
  pickedSide: "HOME" | "AWAY" | "DRAW" | null;
  // Which side the real h2h market had as the moneyline favorite, for MONEYLINE
  // picks only (see schema.prisma's Pick.mlFavoredSide and favoriteOrUnderdog).
  // null for every non-MONEYLINE pick and whenever the game couldn't be matched
  // to a live odds row with a usable h2h market.
  mlFavoredSide: "HOME" | "AWAY" | null;
  // Whichever leg actually got resolved, whenever the resolved game is
  // confirmed part of a real MLB doubleheader (game.doubleHeaderStatus "Y"
  // or "S") - read straight from that game's own MLB gameNumber metadata,
  // regardless of whether item.gameNumber came from the pick's own text or
  // pickBestScheduleCandidate's earliest-not-final default. Null whenever
  // the resolved game isn't actually part of a doubleheader at all (a single
  // game on the slate; see the ignored-gameNumber review-note log below).
  // Written to Pick.gameNumber as-is by the caller.
  resolvedGameNumber: 1 | 2 | null;
  // Set only when resolution failed BECAUSE this is a confirmed doubleheader
  // (MLB flags it) whose every leg is already final - the one failure reason
  // that gets its own caller-facing message ("add manually") instead of the
  // generic "couldn't match to today's schedule" one, since there's nothing
  // left to default to. False for every other unmatched reason.
  doubleheaderBothLegsFinal: boolean;
  // Real-time ingest only: the matched game was already FINAL when the line arrived and the line does not name both
  // of its teams - the import holds the pick for review (see above). nickname is the team the review row lists games
  // for. null everywhere else.
  finalHold: { nickname: string } | null;
  // The matched game's feed id and status at import, or null when unmatched (the review row's best-match chip).
  matchedGame: { id: string; status: ScoreGame["status"] } | null;
  // The matched game was already in progress at import (Pick.enteredLive). False when unmatched.
  enteredLive: boolean;
  // The matched game starts more than FAR_FUTURE_HOURS after the import (lib/far-future-game.ts). False when unmatched.
  farFuture: boolean;
  // The import's +EV result for a full-game ML / spread / total (ev-check.ts evImportFields): computed from the odds this
  // import already loaded, only with a pricing loader, a matched game that has not started and a real (not DEFAULTED)
  // price. Empty otherwise. Spread into the pick row; lib/ev-stamp.ts turns it into EV columns at insert.
  ev: EvImportFields;
  // The wrong-sign check (lib/spread-sign-check.ts), for a full-game spread on a game not yet started whose team the
  // market lists. signFix: the sign was lost - `description` is the bet text with it flipped (what was priced and what
  // the row stores) and `note` goes on Pick.notes. signDoubt: an opposite sign that is not clearly a slip, on a line
  // with no real price - the unattended import holds it for review (importPicksForUser holdSpreadSign). Both null
  // everywhere else.
  signFix: { description: string; note: string } | null;
  signDoubt: { note: string } | null;
}> {
  // The item as resolved: the posted one, or - after the wrong-sign check corrects a lost sign - the same item with its
  // spread flipped, so everything below prices and stamps the corrected line.
  let item = postedItem;
  let signFix: { description: string; note: string } | null = null;
  let signDoubt: { note: string } | null = null;
  let signVerdictDoubtOut: { posted: number; market: number; team: string } | null = null;
  let homeTeam = item.description;
  let awayTeam = "-";
  let gameTime = new Date();
  // A price read from the odds feed for a line that has none of its own. Every
  // lookup below runs only when !item.hasExplicitOdds.
  let feedPrice: number | null = null;
  // Set only when feedPrice came off a game line (h2h/spreads/totals): the bookmaker and the odds event it was read off.
  let pricedPoint: { book: string; eventId: string } | null = null;
  // NBA props only (nba-prop-odds.ts): where a prop price came from, why there was none, and the line it is for.
  let pricedProp: { book: string; capturedAt: Date } | null = null;
  // The book behind a price that carries no time of its own (NFL prop, anytime goal, 3-way off the snapshot,
  // alternate line): stamped on Pick.oddsBook beside the snapshot's time.
  let snapshotBook: string | null = null;
  let propUnpricedReason: OddsNullReason | null = null;
  let propPostedLine: number | null = null;
  const importedAt = new Date();
  let matched = false;
  let pickedSide: "HOME" | "AWAY" | "DRAW" | null = null;
  let mlFavoredSide: "HOME" | "AWAY" | null = null;
  let resolvedGameNumber: 1 | 2 | null = null;
  let doubleheaderBothLegsFinal = false;
  let finalHold: { nickname: string } | null = null;
  let matchedGame: { id: string; status: ScoreGame["status"] } | null = null;
  let enteredLive = false;

  const liveSportKey = LIVE_SPORTS.find((s) => s.label.toUpperCase() === item.sportName.toUpperCase())?.key;
  const resolvable = Boolean(liveSportKey && RESOLVABLE_SPORT_KEYS.includes(liveSportKey));
  if (liveSportKey && resolvable) {
    // Some parse-catalog nicknames aren't a SUFFIX of the real live-schedule
    // team name the way a bare mascot is ("cubs" ends "Chicago Cubs"):
    // NCAAF school keys are a PREFIX ("lsu"), and the curated pro slang
    // aliases ("halos", "dbacks", "habs") are neither. TEAM_NICKNAME_CANONICAL
    // translates each to the canonical mascot phrase that IS the suffix, so
    // every endsWith check below (lookupGame's game-resolution, pickedSide,
    // and the odds-lookup side) keeps working unchanged. A no-op for a bare
    // mascot (not in the table -> falls back to itself), and a no-op for any
    // nickname that somehow isn't in the table (same safe "just won't match"
    // behavior as today). Deduped after translation: a capper who writes
    // both the full name and an alias ("Diamondbacks (Dbacks) -1.5") would
    // otherwise hand lookupGame two nicknames that both resolve to the same
    // team, which it reads as a two-team matchup and fails.
    const nicknames = canonicalNicknames(item);
    const requestDay = dayRule?.requestDay ?? tokenRequestDay(importedAt);
    const dayMatch: TokenDayMatch = { requestDay, namedDay: namedPickDay(item.raw ?? item.description, requestDay) };
    let lookup: ScheduleCandidateResult = forceGame
      ? { game: forceGame, doubleheaderBothLegsFinal: false }
      : await lookupGame(liveSportKey, nicknames, item.gameNumber, getOdds, dayMatch, importedAt, item.description);
    // One retry before giving up - covers a transient miss/blip against the
    // live schedule source rather than treating it as a genuine non-match.
    if (!lookup.game && retryOnMiss && !forceGame) {
      await new Promise((resolve) => setTimeout(resolve, UNMATCHED_RETRY_DELAY_MS));
      lookup = await lookupGame(liveSportKey, nicknames, item.gameNumber, getOdds, dayMatch, importedAt, item.description);
    }
    let game = lookup.game;
    doubleheaderBothLegsFinal = lookup.doubleheaderBothLegsFinal;
    if (realTimeIngest && !forceGame) {
      const hold = await telegramFinalHold(liveSportKey, nicknames, game, requestDay, importedAt, (sk, nick, day, at) => teamFinalOnDay(sk, nick, day, at, getOdds));
      if (hold) {
        finalHold = { nickname: hold.nickname };
        game = hold.game;
      }
    }
    if (game) {
      matched = true;
      matchedGame = { id: game.id, status: game.status };
      homeTeam = game.homeTeam;
      awayTeam = game.awayTeam;
      gameTime = new Date(game.commenceTime);
      // Already being played (Pick.enteredLive). Priced exactly like any started game: the capper's own odds when the
      // line has them, else the game's last pre-game price (#446, pricing.forGame) - never left unpriced, so the pick
      // keeps its FAV/DOG category and mlFavoredSide like every other. A game already FINAL is not "entered live".
      enteredLive = isInProgressAt(game, importedAt);
      if (lookup.skippedCurrent) {
        // Diagnostics only: how often a pick lands on another game while the team's current one was live or final.
        console.log(
          "[import-match] matched a game other than the team's current one",
          JSON.stringify({
            sport: item.sportName,
            description: item.description,
            realTimeIngest,
            matched: { homeTeam, awayTeam, commenceTime: game.commenceTime, status: game.status },
            current: lookup.skippedCurrent,
          })
        );
      }

      if (game.doubleHeaderStatus === "Y" || game.doubleHeaderStatus === "S") {
        // Confirmed part of a real MLB doubleheader - stamp whichever leg
        // actually got resolved (read from the resolved game's own MLB
        // metadata, not blindly item.gameNumber), whether that came from the
        // pick's own text or pickBestScheduleCandidate's earliest-not-final
        // default when the text had no game-number signal at all.
        if (typeof game.gameNumber === "number") {
          resolvedGameNumber = game.gameNumber as 1 | 2;
        }
      } else if (item.gameNumber !== null) {
        // The pick's text specified a game number, but the resolved game
        // isn't actually part of a doubleheader (single game on the slate -
        // see pickBestScheduleCandidate's early "one candidate" return,
        // which never even looks at gameNumber). Non-blocking: resolved
        // normally, gameNumber just isn't stamped on the row.
        console.log(
          "[resolveGameAndOdds] pick specified a game number but only one game was found for this matchup on the slate - resolved normally, gameNumber not stamped",
          JSON.stringify({ description: item.description, gameNumber: item.gameNumber, homeTeam, awayTeam, gameTime })
        );
      }

      if (
        (item.betType === "MONEYLINE" || item.betType === "SPREAD" || item.betType === "TEAM_TOTAL") &&
        nicknames.length === 1
      ) {
        pickedSide = sideForNickname(game, nicknames[0], liveSportKey);
      } else if (
        (item.betType === "MONEYLINE" || item.betType === "SPREAD" || item.betType === "TEAM_TOTAL") &&
        nicknames.length === 2 &&
        liveSportKey !== MMA_SPORT_KEY
      ) {
        // The line names its opponent too ("Iowa Hawkeyes +4 (vs Tennessee Volunteers 12/19)", the Telegram reader's
        // form): the side is the one team the bet text itself names. Both or neither named: no side, as before.
        const lead = leadNickname(item.description, nicknames, item.sportName);
        if (lead) pickedSide = sideForNickname(game, lead, liveSportKey);
      } else if (item.betType === "MONEYLINE" && liveSportKey === MMA_SPORT_KEY && nicknames.length === 2) {
        // A fighter's moneyline carries [fighter, opponent] (recover-unresolved-lines), the pair the fight is found by:
        // the first name is the side picked. Without it the pick had no side, so it sat under Other markets on Live,
        // was priced at the -110 default and got no Fav/Dog category.
        pickedSide = sideForNickname(game, nicknames[0], liveSportKey);
      }

      // A 3-way moneyline on the draw is on neither team, however many of
      // them the line names.
      const isThreeWay = item.betType === "MONEYLINE" && item.period === "REGULATION";
      if (isThreeWay && threeWayWording(item.description) === "DRAW") {
        pickedSide = "DRAW";
      }

      if (item.betType === "MONEYLINE") {
        // The real favored side from the h2h market - the one signal the odds
        // sign can't recover for a juiced near-pick'em (both sides negative).
        // MONEYLINE only; SPREAD's fav/dog already comes correctly off the line
        // sign. One getOddsForSport read, memoized within the request (and
        // already triggered above for any no-explicit-odds pick in the batch).
        mlFavoredSide = await findFavoredSide(liveSportKey, game, getOdds);
      }

      // Wrong-sign check (lib/spread-sign-check.ts): a full-game spread on a game not yet started, against the market's
      // number for the same team off the odds this request already loaded (getOdds - the snapshot game matching read;
      // no paid call, no new read). A lost sign is corrected before pricing, so the pick is priced and filed at the
      // capper's real number; an unclear one is remembered and decided after pricing (signDoubt below).
      if (
        signCheck &&
        item.betType === "SPREAD" &&
        item.period === "FULL_GAME" &&
        (pickedSide === "HOME" || pickedSide === "AWAY") &&
        !enteredLive &&
        gameTime.getTime() > importedAt.getTime() &&
        liveSportKey !== MMA_SPORT_KEY
      ) {
        const postedLine = importLine("SPREAD", item.description);
        const team = pickedSide === "HOME" ? game.homeTeam : game.awayTeam;
        const market =
          postedLine !== null && postedLine !== 0
            ? await findMarketSpreadConsensus(liveSportKey, game, pickedSide === "HOME" ? "home" : "away", getOdds)
            : null;
        if (postedLine !== null && market !== null) {
          const verdict = spreadSignVerdict(postedLine, market);
          const fixed = verdict.kind === "slip" ? flipSpreadSignInText(item.description) : null;
          // Corrected only when the text names the matched team: if the import matched the other side, the flip would
          // only move the error, so that line is treated as unclear instead.
          const namesTeam = textNamesTeam(item.description, team);
          if (verdict.kind === "slip" && namesTeam && fixed !== null && importLine("SPREAD", fixed) === verdict.corrected) {
            signFix = { description: fixed, note: signSlipNote(team, postedLine, verdict.corrected, market) };
            item = { ...item, description: fixed };
            console.log(
              "[spread-sign] corrected",
              JSON.stringify({ sport: item.sportName, posted: postedLine, corrected: verdict.corrected, market, team, raw: postedItem.raw ?? postedItem.description })
            );
          } else if (verdict.kind !== "ok") {
            signVerdictDoubtOut = { posted: postedLine, market, team };
          }
        }
      }

      // Every feed price lookup below: only for a line with no price of its own.
      const priceFromFeed = !item.hasExplicitOdds;
      if (priceFromFeed && item.betType === "PLAYER_PROP") {
        // Separate from the MONEYLINE/SPREAD/TOTAL path below - a player
        // prop has no home/away side, so it needs its own parsed identity
        // (player + market + Over/Under + line) rather than the
        // nicknames[0]-vs-homeTeam side derivation the other bet types use.
        // Re-parses item.description (the same text becoming betDetail) the
        // same way playerProp does further down in bulkImportPicksAction -
        // never a separate/parallel parse, same "one function, re-read
        // wherever needed" pattern as parseTouchdownProp/extractLine.
        // parseAnyPlayerProp, not the NFL-only parsePlayerProp: it reads NFL
        // text exactly as that one does (NFL is tried first) and also names
        // the NHL markets, of which anytime goal is the one the feed prices.
        const parsedProp = parseAnyPlayerProp(item.description, item.sportName);
        const parsedLine = parsePlayerPropLine(item.description);
        // Anytime TD is the one market with no Over/Under line (one-sided
        // "Yes", see nfl-prop-odds.ts), so it's priced without parsedLine -
        // but only for a genuine full-game anytime-TD pick (isAnytimeTdPick
        // excludes first-TD, multi-TD, Over/Under-TD, rushing-/receiving-only
        // and half/quarter-scoped text, none of which that market prices).
        if (parsedProp && parsedProp.propMarket === "TD") {
          if (isAnytimeTdPick(item.description)) {
            const tdName = stripTeamNamesFromPlayerName(parsedProp.playerName, [game.homeTeam, game.awayTeam], item.sportName);
            const td = tdName ? await resolvePropPoint(liveSportKey, game, { playerName: tdName, propMarket: "TD" }, getOdds) : null;
            if (td !== null) {
              feedPrice = td.price;
              snapshotBook = td.book;
            }
          }
        } else if (parsedProp && parsedProp.propMarket === "ANYTIME_GOAL") {
          // The NHL twin of anytime TD: one-sided "Yes", no line. Only for an
          // NHL game and only the Yes side - the feed's Yes price is not the
          // price of "No Goal Scorer".
          if (liveSportKey === "icehockey_nhl" && nhlAnytimeGoalSide(item.description) === "YES") {
            const goalName = stripTeamNamesFromPlayerName(parsedProp.playerName, [game.homeTeam, game.awayTeam], item.sportName);
            const goal = goalName ? await resolveAnytimeGoalPoint(liveSportKey, game, goalName, getOdds) : null;
            if (goal !== null) {
              feedPrice = goal.price;
              snapshotBook = goal.book;
            }
          }
        } else if (liveSportKey === NBA_SPORT_KEY && parsedProp) {
          // NBA: the line is read after N+ normalization ("25+ points" is Over 24.5), the same text grading reads.
          // Priced at its exact line only, from the event's prop market bought on demand (nba-prop-odds.ts).
          const nbaLine = parsePlayerPropLine(normalizeNbaNPlus(item.description));
          if (nbaLine) {
            propPostedLine = nbaLine.line;
            const playerName = stripTeamNamesFromPlayerName(parsedProp.playerName, [game.homeTeam, game.awayTeam], item.sportName);
            if (playerName && buyPropOdds) {
              const nba = await findNbaPropPrice(
                game,
                { playerName, propMarket: parsedProp.propMarket, side: nbaLine.direction === "OVER" ? "Over" : "Under", point: nbaLine.line },
                getOdds
              );
              if (nba.price !== null) {
                feedPrice = nba.price;
                pricedProp = { book: nba.book, capturedAt: nba.capturedAt };
              } else {
                propUnpricedReason = nba.reason;
              }
            }
          }
        } else if (liveSportKey === NFL_SPORT_KEY && parsedProp && parsedLine && isNflPricedPropMarket(parsedProp.propMarket)) {
          // NFL Over/Under props: the day's snapshot at the exact line, then - on the same switch as the NBA prop
          // purchase - the stat's main market for a stat the snapshot doesn't carry, and the alternate ladder for a
          // player listed at another number (nfl-prop-event-odds.ts). The capper's team nickname is stripped from the
          // player name first, as below.
          const playerName = stripTeamNamesFromPlayerName(parsedProp.playerName, [game.homeTeam, game.awayTeam], item.sportName);
          if (playerName) {
            const nfl = await findNflPropPrice(
              game,
              { playerName, propMarket: parsedProp.propMarket, side: parsedLine.direction === "OVER" ? "Over" : "Under", point: parsedLine.line },
              getOdds,
              { buy: buyPropOdds }
            );
            if (nfl.price !== null) {
              feedPrice = nfl.price;
              if (nfl.capturedAt !== null) pricedProp = { book: nfl.book, capturedAt: nfl.capturedAt };
              else snapshotBook = nfl.book;
            } else {
              propUnpricedReason = nfl.reason;
            }
          }
        } else if (parsedProp && parsedLine && isNflOddsPropMarket(parsedProp.propMarket)) {
          // parsePlayerProp leaves a capper-included team nickname in the
          // player name untouched (e.g. "Chiefs Travis Kelce" from "Chiefs
          // Travis Kelce Over 42.5 Receiving Yards" - it's needed for game
          // resolution, done separately before this point). Strip it the
          // same way resolveTouchdownProp does before fuzzy-matching against
          // a real name, or "Travis Kelce" in the odds snapshot would never
          // match "Chiefs Travis Kelce" here.
          const playerName = stripTeamNamesFromPlayerName(parsedProp.playerName, [game.homeTeam, game.awayTeam], item.sportName);
          const prop = playerName
            ? await resolvePropPoint(
                liveSportKey,
                game,
                {
                  playerName,
                  propMarket: parsedProp.propMarket,
                  side: parsedLine.direction === "OVER" ? "Over" : "Under",
                  point: parsedLine.line,
                },
                getOdds
              )
            : null;
          if (prop !== null) {
            feedPrice = prop.price;
            snapshotBook = prop.book;
          }
        }
      } else if (priceFromFeed && isThreeWay) {
        // Priced from h2h_3_way and nothing else. The 2-way h2h price includes
        // overtime and the shootout - a different bet - so there is no
        // fallback to it: no 3-way price means the line keeps its own.
        // A game on a later day's slate has no h2h_3_way in the snapshot yet: its event's market is bought on demand
        // (nhl-event-odds.ts), on the same switch as the NBA prop purchase.
        if (pickedSide && liveSportKey === NHL_SPORT_KEY) {
          const threeWay = await findNhlThreeWayPrice(game, pickedSide, getOdds, { buy: buyPropOdds });
          if (threeWay.price !== null) {
            feedPrice = threeWay.price;
            if (threeWay.capturedAt !== null) pricedProp = { book: threeWay.book, capturedAt: threeWay.capturedAt };
            else snapshotBook = threeWay.book;
          } else {
            propUnpricedReason = threeWay.reason;
          }
        }
      } else if (priceFromFeed && liveSportKey === NHL_SPORT_KEY && nhlPeriodMarketKey(item.betType, item.period) !== null) {
        // An NHL period bet (1st / 2nd / 3rd period moneyline, spread, total, 1st-period team total): the snapshot is
        // full-game only, so the event's period market is bought on demand (nhl-event-odds.ts), priced at the pick's
        // own team, side and exact line.
        const periodSide = item.totalSide ?? (totalSideFromText(item.description) === "OVER" ? "over" : totalSideFromText(item.description) === "UNDER" ? "under" : undefined);
        const periodLine = importLine(item.betType, item.description) ?? item.inferredLine ?? null;
        if (buyPropOdds) {
          const period = await findNhlPeriodPrice(
            game,
            {
              betType: item.betType as NhlPeriodBet,
              period: item.period!,
              team: pickedSide === "HOME" || pickedSide === "AWAY" ? pickedSide : null,
              side: periodSide === "over" ? "Over" : periodSide === "under" ? "Under" : null,
              point: periodLine,
            },
            getOdds
          );
          if (period.price !== null) {
            feedPrice = period.price;
            pricedProp = { book: period.book, capturedAt: period.capturedAt };
          } else {
            propUnpricedReason = period.reason;
          }
        }
      } else if (priceFromFeed && item.betType === "TEAM_TOTAL" && teamTotalMarkets(liveSportKey, item.period) !== null) {
        // The snapshot has no team-total market: the event's team_totals (or team_totals_h1), then its alternate
        // ladder on a miss, is bought on demand (team-total-odds.ts) - NFL, NCAAF, NBA, NCAAB and NHL - priced at the
        // pick's own team, side and exact line. No side or no line: no price, as before.
        const ttSide = item.totalSide ?? (totalSideFromText(item.description) === "OVER" ? "over" : totalSideFromText(item.description) === "UNDER" ? "under" : undefined);
        const ttLine = importLine(item.betType, item.description) ?? item.inferredLine ?? null;
        if (buyPropOdds && (pickedSide === "HOME" || pickedSide === "AWAY") && ttSide && ttLine !== null) {
          const tt = await findTeamTotalPrice(
            liveSportKey,
            game,
            { team: pickedSide, side: ttSide === "over" ? "Over" : "Under", point: ttLine, period: item.period! },
            getOdds
          );
          if (tt.price !== null) {
            feedPrice = tt.price;
            pricedProp = { book: tt.book, capturedAt: tt.capturedAt };
          } else {
            propUnpricedReason = tt.reason;
          }
        }
      } else if (priceFromFeed) {
        // A non-TOTAL bet is priced off the same side pickedSide captured
        // above, and not at all when that is null (a same-mascot matchup, a
        // line naming both teams, a nickname ending neither team's name): a
        // price read off a guessed side is the other team's price. This used
        // to fall back to "away" whenever the first nickname didn't end the
        // home team's name.
        const side =
          item.betType === "TOTAL" || item.betType === "TEAM_TOTAL"
            ? item.totalSide
            : pickedSide === "HOME"
            ? "home"
            : pickedSide === "AWAY"
            ? "away"
            : null;

        // Team totals in NFL / NCAAF / NBA / NCAAB / NHL are priced above (team-total-odds.ts). For any other
        // league or period no team-total market exists in this app's cached odds
        // (getOddsForSport only fetches h2h/spreads/totals) - findMarketPrice
        // has no TEAM_TOTAL case and returns null for it, same as it already
        // does for NRFI, so this is a no-op price lookup rather than a real
        // one; team-total picks keep whatever odds the capper typed (or the
        // -110 default), same as before this bet type existed.
        // The pick's own line, same derivation the import stores on Pick.line -
        // the price has to be for that exact number (see findMarketPrice).
        const line = importLine(item.betType, item.description) ?? item.inferredLine ?? null;
        // Priced from the pricing loader: the same snapshot games, or - when that snapshot is older than the
        // freshness window - one shared fresh listing (fresh-odds.ts). A game that has already started is priced from
        // the newest retained listing fetched before its tip when that is newer (pricing.forGame). Game matching
        // above stays on getOdds.
        const point =
          side && item.betType !== "TEAM_TOTAL"
            ? await findMarketPricePoint(liveSportKey, game, item.betType, side, { line, period: item.period ?? "UNKNOWN" }, pricing ? pricing.forGame(game) : getOdds)
            : null;
        if (point) pricedPoint = { book: point.book, eventId: point.eventId };
        let marketPrice: number | null = point?.price ?? null;
        // The snapshot has each book's main line only. A pick at any other
        // number is priced from the event's alternate market, same exact-line
        // rule; no match there either leaves it unpriced as before.
        if (
          marketPrice === null &&
          altLines &&
          // MMA: no alternate fight markets are bought (round totals aren't graded yet).
          liveSportKey !== "mma_mixed_martial_arts" &&
          side &&
          line !== null &&
          item.period === "FULL_GAME" &&
          (item.betType === "SPREAD" || item.betType === "TOTAL")
        ) {
          const alt = await findAltLinePoint(liveSportKey, game, item.betType, side, line, getOdds);
          marketPrice = alt?.price ?? null;
          // Stamped with when that alternate market was bought, not the day's snapshot time (which could be ~20 h
          // earlier, 2026-12-27: PICKS Office 76ers -8.5).
          if (alt) pricedProp = { book: alt.book, capturedAt: alt.capturedAt };
        }
        if (marketPrice !== null) {
          feedPrice = marketPrice;
        }
      }
    }
  }

  const { odds, oddsSource } = resolvePickPrice(item, feedPrice);
  // An opposite-sign line the books do not hang at all (no market price, main or alternate, and none stated): a person
  // looks before it is logged. A line with a real price is a number the books offer, and is left as posted.
  if (signVerdictDoubtOut && oddsSource === "DEFAULTED") {
    signDoubt = { note: signDoubtNote(signVerdictDoubtOut.team, signVerdictDoubtOut.posted, signVerdictDoubtOut.market) };
    console.log("[spread-sign] doubt", JSON.stringify({ sport: item.sportName, ...signVerdictDoubtOut, raw: postedItem.raw ?? postedItem.description }));
  }

  // When the data that priced a MARKET pick was read. A game line carries its event's own time; an alternate line, an
  // on-demand prop or event market carries the time it was bought (pricedProp); a price read off a prop cache merged
  // into the snapshot is stamped with the snapshot's time (the data is at least that new) - the snapshot
  // the game was priced from: its own ET day's row once that day is over (pastSnapshotDateFor), else today's.
  let priced: { capturedAt: Date | null; book: string | null } | null = null;
  if (oddsSource === "MARKET" && liveSportKey) {
    const pastFetchDate = pastSnapshotDateFor(gameTime.toISOString());
    priced = pricedProp
      ? pricedProp
      : pricedPoint
      ? { capturedAt: pricing?.capturedAt(liveSportKey, pricedPoint.eventId) ?? null, book: pricedPoint.book }
      : {
          capturedAt: (await (pastFetchDate === undefined ? pricing?.snapshotAt(liveSportKey) : pricing?.snapshotAt(liveSportKey, pastFetchDate))) ?? null,
          book: snapshotBook,
        };
  }
  const posted = postedOddsCapture({
    oddsSource,
    importedAt,
    line: propPostedLine ?? importLine(item.betType, item.description) ?? item.inferredLine ?? null,
    priced,
    // A started game outranks the NBA prop reason, as it does every other (unpricedReasonFor).
    unpricedReason:
      oddsSource === "DEFAULTED"
        ? propUnpricedReason && gameTime.getTime() > importedAt.getTime()
          ? propUnpricedReason
          : unpricedReasonFor({ betType: item.betType, gameTime, importedAt })
        : null,
  });

  const ev: EvImportFields =
    matched && liveSportKey && pricing && oddsSource !== "DEFAULTED" && gameTime.getTime() > importedAt.getTime()
      ? await evImportFields({
          sportKey: liveSportKey,
          game: { homeTeam, awayTeam, commenceTime: gameTime.toISOString() },
          betType: item.betType,
          period: item.period,
          pickedSide,
          totalSide: item.totalSide,
          line: importLine(item.betType, item.description) ?? item.inferredLine ?? null,
          odds,
          loader: pricing.forGame({ homeTeam, awayTeam, commenceTime: gameTime.toISOString() }),
        })
      : {};

  return {
    homeTeam,
    awayTeam,
    gameTime,
    odds,
    oddsSource,
    posted,
    ev,
    resolvable,
    matched,
    pickedSide,
    mlFavoredSide,
    resolvedGameNumber,
    doubleheaderBothLegsFinal,
    finalHold,
    matchedGame,
    enteredLive,
    farFuture: matched && isFarFutureGame(item.sportName, gameTime, importedAt),
    signFix,
    signDoubt,
  };
}

// Telegram's finished-game hold (resolveGameAndOdds' finalHold). Given what the day rule matched:
//   - a FINAL game, with the line naming fewer than two teams: held, on that game.
//   - a FINAL game whose two teams the line names ("Army ML vs UMBC"): not held - the capper said which game.
//   - anything else (an upcoming game, or no game) while a team the line names already finished its game on the
//     arrival day: held, re-targeted to that finished game (a named opponent that is not today's opponent).
// null: no hold. A matched game on the arrival day is the team's game that day, so the per-team check runs only when
// the match is on another day or there is none (no extra read on the common "game is today" path).
export type FindTeamFinal = (sportKey: string, nickname: string, dayKey: string, at: Date) => Promise<ScoreGame | null>;
export async function telegramFinalHold(
  sportKey: string,
  nicknames: string[],
  game: ScoreGame | null,
  requestDay: string,
  at: Date,
  findFinal: FindTeamFinal
): Promise<{ nickname: string; game: ScoreGame } | null> {
  if (nicknames.length === 0) return null;
  if (game && game.status === "final") {
    if (nicknames.length >= 2) return null;
    return { nickname: nicknames[0], game };
  }
  if (game && easternDateKey(new Date(game.commenceTime)) === requestDay) return null;
  for (const nickname of nicknames) {
    const final = await findFinal(sportKey, nickname, requestDay, at);
    if (final && (!game || final.id !== game.id)) return { nickname, game: final };
  }
  return null;
}

// The team's FINISHED game on Eastern day `dayKey`, through the same matcher as the pick (resolveGameForNickname,
// the day rule with that day named: cached score feed first). null when that day's game is not final by `at`.
async function teamFinalOnDay(sportKey: string, nickname: string, dayKey: string, at: Date, getOdds: OddsLoader): Promise<ScoreGame | null> {
  const { game } = await resolveGameForNickname(sportKey, nickname, { getOdds, day: { requestDay: dayKey, namedDay: dayKey }, referenceTime: at });
  if (!game || game.status !== "final" || easternDateKey(new Date(game.commenceTime)) !== dayKey || Date.parse(game.commenceTime) > at.getTime()) return null;
  return game;
}

// Read-only preview enrichment: the client-side catalog parser has no access
// to live odds (it only runs parseCatalog in the browser), so the "Drop
// Catalog" preview always showed the -110 default even when a real price was
// about to be looked up at actual import time - confusing, since the two
// numbers could silently differ. This runs the same resolution+lookup logic
// bulkImportPicksAction uses, without persisting anything, so the preview
// matches what actually gets saved.

// The game a preview row resolved to - gameTime as an ISO string so it
// crosses the server-action boundary unchanged.
// inProgress: the game was already being played when the preview resolved it (the import stores enteredLive).
export type PreviewMatchedGame = { homeTeam: string; awayTeam: string; gameTime: string; inProgress: boolean };

// previewBulkImportOdds plus the matchup each row resolved to, for the Match
// results panel's "Away @ Home - time" sub-line and its far-future warning
// (lib/far-future-game.ts). `games` is read off the SAME resolveGameAndOdds
// result the odds come from - no extra lookup. Every row is matched, the
// capper's-own-odds rows included (they need the warning as much as any): for
// those resolveGameAndOdds reads no price, so `odds` only ever carries rows
// without one, as before.
// leagues: rows the league check moved to the other league (the form shows them there); leagueHolds: rows it could not
// place (the form asks its team question about them before import).
export async function previewBulkImportMatchesCore(items: ResolvableItem[]): Promise<{
  odds: Record<number, number>;
  games: Record<number, PreviewMatchedGame>;
  leagues: Record<number, { sportName: string; teamNicknames: string[] }>;
  leagueHolds: Record<number, LeagueHold>;
}> {
  const getOdds = createRequestOddsLoader();
  declareImportItems(getOdds, items);
  // The same pricing the import will use, so the price shown is the price stored.
  const pricing = createPricingOddsLoader(getOdds);

  const enriched: Record<number, number> = {};
  const games: Record<number, PreviewMatchedGame> = {};
  const leagues: Record<number, { sportName: string; teamNicknames: string[] }> = {};
  const leagueHolds: Record<number, LeagueHold> = {};
  await Promise.all(
    items.map(async (item, i) => {
      const { odds, matched, homeTeam, awayTeam, gameTime, enteredLive, league, leagueHold } = await resolveGameAndOdds(item, getOdds, {
        altLines: true,
        buyPropOdds: true,
        pricing,
      });
      if (leagueHold) {
        leagueHolds[i] = leagueHold;
        return;
      }
      if (league.sportName !== item.sportName) leagues[i] = league;
      if (matched && !item.hasExplicitOdds && odds !== item.odds) enriched[i] = odds;
      if (matched) games[i] = { homeTeam, awayTeam, gameTime: gameTime.toISOString(), inProgress: enteredLive };
    })
  );
  return { odds: enriched, games, leagues, leagueHolds };
}

export type MissingTotalLineResult = {
  inferredLine: number;
  reason: "missing" | "garbled"; // no digit anywhere in the text vs. some non-parseable number-ish token
};

// Read-only preview, same shape as previewBulkImportOdds: flags TOTAL picks
// whose raw bet text had no parseable number at all (e.g. "Cubs under a")
// and looks up today's real market total for that specific game, so the UI
// can show it to the user for explicit confirm/reject before import - see
// bulkImportPicksAction, which refuses to persist a TOTAL pick with no
// number unless the client already confirmed an inferredLine for it.
//
// Deliberately never touches a TOTAL pick that already has a real, valid
// number - extractLine returning non-null means the capper specified an
// actual (possibly alternate) line, which must never be overridden.
// dayRule: the bot API's day rule (see resolveGameAndOdds), so the proposed line is the matched game's. Unset elsewhere.
// getOdds: the caller's request-wide odds loader (the catalog ingest shares one across every step); a fresh one otherwise.
export async function previewMissingTotalLinesCore(
  items: ResolvableItem[],
  dayRule?: TokenDayRule,
  getOdds: OddsLoader = createRequestOddsLoader()
): Promise<Record<number, MissingTotalLineResult>> {
  // Only the lines this preview looks a total up for read a game in full.
  declareImportItems(
    getOdds,
    items.filter((item) => item.betType === "TOTAL" && item.totalSide && extractLine("TOTAL", item.description) === null)
  );

  const results: Record<number, MissingTotalLineResult> = {};
  await Promise.all(
    items.map(async (item, i) => {
      if (item.betType !== "TOTAL" || !item.totalSide) return;
      if (extractLine("TOTAL", item.description) !== null) return;

      const itemSportKey = sportKeyFor(item.sportName);
      if (!itemSportKey || !RESOLVABLE_SPORT_KEYS.includes(itemSportKey)) return;

      const { matched, homeTeam, awayTeam, gameTime, league } = await resolveGameAndOdds(item, getOdds, { dayRule });
      if (!matched) return;
      // The matched game's league (the league check may have moved the pick).
      const liveSportKey = sportKeyFor(league.sportName);
      if (!liveSportKey) return;

      const point = await findMarketTotalLine(
        liveSportKey,
        { homeTeam, awayTeam, commenceTime: gameTime.toISOString() },
        item.totalSide,
        getOdds
      );
      if (point === null) return;

      results[i] = { inferredLine: point, reason: /\d/.test(item.description) ? "garbled" : "missing" };
    })
  );
  return results;
}

export type DuplicateCheckItem = ResolvableItem & { capperName: string; period: Period };
// Re-exported so callers of checkDuplicatePicksAction keep importing it from
// here; the shape lives in @/lib/duplicate-pick-detection now.
export type { DuplicateFlag };

// A duplicate is specifically the SAME capper + SAME game + SAME bet type
// AND side AND game-segment (e.g. two "Cubs Moneyline" picks) - NOT just the
// same team, and NOT the same capper on the same game with a different bet (a
// capper can legitimately have both "Cubs Moneyline" and "Cubs -1.5" on one
// game, or a full-game "Over 54.5" AND a "Q1 Over 12.5").
// pickCategory draws the side-aware line (FAV_ML vs DOG_ML, SPREAD_MINUS vs
// SPREAD_PLUS, OVER vs UNDER), so it's reused here rather than re-deriving
// "same side" from scratch - but pickCategory only forks by period for
// FIRST_HALF, so `period` is compared alongside it: a quarter / 2nd-half /
// period pick classifies into the same OVER/UNDER/ML/SPREAD bucket as its
// full-game counterpart, and only the period tells them apart.
// Odds/line/units are deliberately never compared - two picks on the same
// side and segment with different prices are still the same pick logged
// twice, per how this was scoped with the user, so "Clemson +6.5" and
// "Clemson +7" are already the same SPREAD_PLUS pick here.
//
// Each item is checked against BOTH (a) this user's already-logged picks
// and (b) the EARLIER items in this same paste. (b) is what catches the
// "Clemson +6.5"/"Clemson +7" case: those never touch the database yet, so
// a DB-only check (all this used to do) let a paste duplicate itself
// silently. The first occurrence in the paste imports; the second onward is
// flagged, exactly like a re-import of an already-logged pick.
//
// Read-only, same pattern as previewBulkImportOdds: keyed by each item's
// position in the input array so the caller can remap into `parsed` indices.
// dayRule: the bot API's day rule (see resolveGameAndOdds), so "same game" is the game the import will match. Unset elsewhere.
// getOdds: as on previewMissingTotalLinesCore.
export async function checkDuplicatePicksForUser(
  userId: string,
  items: DuplicateCheckItem[],
  dayRule?: TokenDayRule,
  getOdds: OddsLoader = createRequestOddsLoader()
): Promise<Record<number, DuplicateFlag>> {
  const user = { id: userId };
  declareImportItems(getOdds, items);

  // The review screen's read-only preview: the cached roster is enough (any capper write busts it).
  const existingCappers = await getCapperRoster(user.id);
  const capperByNormalizedName = new Map(existingCappers.map((c) => [normalizeName(c.name), c]));

  // Phase 1 - resolve every item (no database): which game, which side, which
  // dedup key. The schedule/odds lookups are cached and shared per request.
  type Resolved = Omit<ResolvedDupCandidate, "dbDuplicateLabel"> & { capperId: string | null; sportName: string };
  const resolved = await Promise.all(
    items.map(async (item0, index): Promise<Resolved | null> => {
      const normalized = normalizeName(item0.capperName);
      const capper = capperByNormalizedName.get(normalized);
      const capperKey = capper ? capper.id : "new:" + normalized;
      const capperName = capper ? capper.name : item0.capperName;

      // Only checked once resolved to a real scheduled game - without that,
      // "same game" has nothing reliable to compare against (see
      // resolveGameAndOdds; unresolved items fall back to placeholder
      // homeTeam/awayTeam values that aren't safe to match on).
      const { homeTeam, awayTeam, gameTime, odds, oddsSource, matched, pickedSide, mlFavoredSide, league } =
        await resolveGameAndOdds(item0, getOdds, { dayRule });
      if (!matched) return null;
      // Compared in the league the import will save it under (the league check may move it).
      const item = { ...item0, ...league };

      // odds (not item.odds) - for a pick with no explicit price, item.odds
      // is still the parser's un-resolved default and would misclassify a
      // moneyline's favorite/underdog side (see favoriteOrUnderdog). odds is
      // resolveGameAndOdds' resolved real market price for this exact pick.
      // pickedSide + mlFavoredSide let pickCategory tell FAV_ML from DOG_ML in a
      // juiced pick'em, where without them "Phillies ML" and "Diamondbacks ML"
      // both classify as FAV_ML and the real opposite-side pick gets wrongly
      // flagged here as a duplicate of the first.
      const period = item.period;
      const line = importLine(item.betType, item.description);
      const category = pickCategory({
        betType: item.betType,
        period,
        betDetail: item.description,
        odds,
        line,
        sportName: item.sportName,
        pickedSide,
        mlFavoredSide,
        oddsSource,
      });
      // TEAM_TOTAL-only widening - see dedupCategory's own comment. A no-op
      // for every other bet type (pickCategory's output already differs by
      // side there).
      const dedupKey = category ? dedupCategory(category, item.betType, item.description, pickedSide, null, item.sportName) : null;
      // Can't determine a comparable side for this bet (e.g. a total with no
      // over/under in its text) - don't guess at a match either way. A
      // moneyline with a known picked team is still comparable without a
      // category (see isSameBet).
      if (!isComparableBet({ betType: item.betType, category: dedupKey, pickedSide })) return null;

      return {
        index,
        capperKey,
        capperName,
        capperId: capper ? capper.id : null,
        sportName: item.sportName,
        homeTeam,
        awayTeam,
        gameTimeMs: gameTime.getTime(),
        category: dedupKey,
        period,
        description: item.description,
        sportKey: sportKeyForName(item.sportName),
        betType: item.betType,
        pickedSide,
      };
    })
  );

  // Phase 2 - the already-logged check, as two statements for the whole paste
  // (it was one sport lookup and one pick read per item, issued concurrently:
  // see duplicate-db-match.ts). A brand-new capper (not yet in this user's
  // list) can't already have a pick logged, by definition, so only items with
  // an existing capper take part.
  const withCapper = resolved.filter((r): r is Resolved & { capperId: string } => r !== null && r.capperId !== null);

  // Sport ids, so the read can scope by sportId: without it, two picks that
  // happen to share literal homeTeam/awayTeam strings across different sports
  // (or a stale/mis-resolved row from an earlier import) can false-positive as
  // a duplicate here even though getPicksForGame - which DOES filter by
  // sportId - would never attribute that row to this game at all, making the
  // flagged "duplicate" invisible under the game's own expander. One query for
  // every distinct name, up front, instead of a per-item lookup racing its own
  // cache under Promise.all.
  const sportNames = Array.from(new Set(withCapper.map((r) => r.sportName.toLowerCase())));
  const sportIdByLowerName =
    sportNames.length === 0
      ? new Map<string, string>()
      : sportIdsByLowerName(
          await prisma.sport.findMany({
            where: { OR: sportNames.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
            select: { id: true, name: true },
            orderBy: { id: "asc" },
          })
        );

  // No Sport row yet for a name means no pick could possibly reference it -
  // those items are left out of the read rather than queried with an
  // impossible id.
  const dbCandidates = new Map<number, DbDupCandidate>();
  for (const r of withCapper) {
    const sportId = sportIdByLowerName.get(r.sportName.toLowerCase());
    if (!sportId) continue;
    dbCandidates.set(r.index, {
      capperId: r.capperId,
      sportId,
      sportName: r.sportName,
      homeTeam: r.homeTeam,
      awayTeam: r.awayTeam,
      gameTimeMs: r.gameTimeMs,
      period: r.period,
      dedupKey: r.category,
      sportKey: r.sportKey,
      betType: r.betType,
      pickedSide: r.pickedSide,
    });
  }
  const where = existingPicksWhere(user.id, Array.from(dbCandidates.values()), MAX_GAME_TIME_DRIFT_MS);
  const existingPicks = where
    ? await prisma.pick.findMany({ where, select: EXISTING_PICK_SELECT, orderBy: { id: "asc" } })
    : [];

  // The DB-vs-earlier-in-paste decision is pure (see duplicate-pick-detection.ts).
  return computeDuplicateFlags(
    resolved
      .filter((r): r is Resolved => r !== null)
      .map(({ capperId: _capperId, sportName: _sportName, ...r }): ResolvedDupCandidate => {
        const candidate = dbCandidates.get(r.index);
        return {
          ...r,
          dbDuplicateLabel: candidate ? dbDuplicateLabel(existingPicks, candidate, MAX_GAME_TIME_DRIFT_MS) : null,
        };
      }),
    MAX_GAME_TIME_DRIFT_MS
  );
}

export async function importPicksForUser(
  userId: string,
  items: BulkImportItem[],
  skippedDuplicates: SkippedDuplicateItem[] = [],
  // How the browser settled ambiguous team names in this paste, for the ops
  // console's Imports tab only (validated in recordImportRun).
  ambiguity: unknown = [],
  // realTimeIngest: set only by the Telegram ingest (catalog-import-orchestrator, from telegram-ingest.ts) - a game
  // already final when the message arrived is never matched (resolveGameAndOdds). The manual paste never sets it.
  // holdFarFuture: a pick matched to a game past its sport's far-future threshold (lib/far-future-game.ts) is not saved
  // unless its item says confirmFarFuture - it is listed in farFutureHeld, and onFarFutureHeld gets the row it
  // would have inserted (the Telegram ingest parks that row in the review queue). The manual paste and the ingest
  // both set it; left off, every matched pick is saved as before.
  // The three below are set only by the bot API's ingest (API_TOKEN batches); the manual paste and Telegram leave them
  // off, so their imports run exactly as before:
  //   dayRule: the bot API's day rule for game matching (resolveGameAndOdds).
  //   skipRecipientFanOut: the picks are NOT copied to the user's active pick recipients.
  //   onItemOutcome: what became of each item (by its index in `items`) - refused in the loop, or inserted / refused
  //     by the insert. Not called for a far-future hold (onFarFutureHeld reports that one).
  // A Telegram line whose game was already FINAL when it arrived (resolveGameAndOdds' finalHold) is held the same way,
  // through onFarFutureHeld, with hold.issue "finished" - whatever holdFarFuture says.
  // With holdFarFuture, a pick the league check held (leagueHold) is listed in leagueHeld and given to onLeagueHeld, and
  // a slash matchup whose written opponent is not the matched game's (opponentHold) is held like a far-future pick, with
  // hold.issue "opponent". confirmFarFuture lets either through.
  // holdSpreadSign (the unattended ingest only - catalog-import-orchestrator): a full-game spread whose sign is the
  // opposite of the market's and not clearly a lost sign, on a line with no real price (resolveGameAndOdds' signDoubt),
  // is held like a far-future pick, with hold.issue "spread_sign" and the reason in hold.detail. confirmFarFuture lets it
  // through. Left off (the manual paste), it is saved as posted, as before. A clear lost sign is corrected on every path.
  {
    realTimeIngest = false,
    holdFarFuture = false,
    holdSpreadSign = false,
    onFarFutureHeld,
    onLeagueHeld,
    dayRule,
    skipRecipientFanOut = false,
    onItemOutcome,
    getOdds = createRequestOddsLoader(),
  }: {
    realTimeIngest?: boolean;
    holdFarFuture?: boolean;
    holdSpreadSign?: boolean;
    onFarFutureHeld?: (itemIndex: number, row: DedupPickRow, hold: GameHold) => void;
    onLeagueHeld?: (itemIndex: number, hold: LeagueHold) => void;
    dayRule?: TokenDayRule;
    skipRecipientFanOut?: boolean;
    onItemOutcome?: (itemIndex: number, outcome: ImportItemOutcome) => void;
    // The caller's request-wide odds loader (the catalog ingest shares one across every step); a fresh one otherwise.
    // The unmatched-line retry below reuses it.
    getOdds?: OddsLoader;
  } = {}
): Promise<BulkImportResult> {
  const user = { id: userId };

  // Refused before any work. See import-limits.ts for the number and its reasoning.
  const capError = importRowCapError(items.length);
  if (capError) return { success: false, error: capError };

  // Nothing is written until the single transaction at the end: this function
  // resolves every item first (no database), then cappers, sports and picks are
  // created together or not at all. It used to find-or-create each item's
  // capper and sport as it went, so an import that timed out part-way, threw,
  // or was refused by the pick limit left cappers behind with no picks.
  //
  // Resolution: every item at once, not one after another. Each lookup reads
  // the same cached schedule/odds feeds, so the items do not wait on each
  // other - and neither do their retries: a line with no matching game used to
  // sleep 1 s and look again, serially, so a paste of N unmatched lines (a day-
  // old card) took N seconds before anything else happened. Now every miss gets
  // ONE shared wait and one more look, on the SAME odds loader: it already
  // drops a failed read, so a retry re-reads only what failed - a fresh loader
  // re-read whole snapshots this request had already read (prod 2026-12-05: the
  // same NCAAB row twice, 0.2 s apart, in one Telegram request).
  type Resolution = Awaited<ReturnType<typeof resolveGameAndOdds>>;
  type Outcome = { ok: true; resolved: Resolution } | { ok: false; err: unknown };
  const resolveOne = (item: BulkImportItem, loader: OddsLoader, pricing: PricingOddsLoader): Promise<Outcome> =>
    resolveGameAndOdds(item, loader, { retryOnMiss: false, altLines: true, buyPropOdds: true, pricing, realTimeIngest, dayRule }).then(
      (resolved): Outcome => ({ ok: true, resolved }),
      (err: unknown): Outcome => ({ ok: false, err })
    );
  declareImportItems(getOdds, items);
  const pricingOdds = createPricingOddsLoader(getOdds);
  const outcomes = await Promise.all(items.map((item) => resolveOne(item, getOdds, pricingOdds)));
  const missed = outcomes.flatMap((o, i) => (o.ok && o.resolved.resolvable && !o.resolved.matched ? [i] : []));
  if (missed.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, UNMATCHED_RETRY_DELAY_MS));
    const second = await Promise.all(missed.map((i) => resolveOne(items[i], getOdds, pricingOdds)));
    missed.forEach((i, k) => {
      outcomes[i] = second[k];
    });
  }

  const errors: string[] = [];
  const unmatchedGames: string[] = [];
  const doubleheaderBothFinal: string[] = [];
  const farFutureHeld: string[] = [];
  // Parallel to farFutureHeld: the index in `items` of each held pick.
  const farFutureHeldIndexes: number[] = [];
  const leagueHeld: string[] = [];
  const leagueHeldItems: { index: number; key: string; options: AmbiguousOption[] }[] = [];
  // toInsert positions whose game was already in progress (row.enteredLive), for the result's "Live entry" list.
  const enteredLiveIdx = new Set<number>();
  // Every item that resolves cleanly gets queued here, not inserted yet -
  // the pick-limit check has to see the FULL batch size before any row is
  // written, or a Free user at 995 picks importing 20 could see the first 5
  // silently succeed before the 6th trips the limit. Items that fail for
  // unrelated reasons (bad data, no matching game) still go to `errors`
  // individually and are simply never queued - that's a different kind of
  // per-item failure than the billing gate below, which is all-or-nothing
  // across whatever DID resolve.
  const toInsert: DedupPickRow[] = [];
  // Parallel to toInsert: the index in `items` each row came from (onItemOutcome reports by item).
  const toInsertItem: number[] = [];
  // Parallel to toInsert: inserted with resolveGameAndOdds' placeholders
  // (no score source for its sport, so no game was looked up) - logged on
  // the import run.
  const fallback: boolean[] = [];
  // Every item dropped below, for the skipped-line log - written once, in one
  // batch, after the loop. Pure bookkeeping: nothing here affects the result.
  const skippedLog: SkippedLineEntry[] = skippedDuplicates.map((d) => ({
    stage: "DUPLICATE_SKIPPED",
    capperName: d.capperName,
    rawText: d.raw,
    guessedSport: d.sportName,
    reason: "Flagged as a possible duplicate and excluded from the import",
  }));
  const logSkip = (item: BulkImportItem, stage: SkippedLineEntry["stage"], reason: string) =>
    skippedLog.push({ stage, capperName: item.capperName, rawText: item.raw ?? item.description, guessedSport: item.sportName, reason });

  // In input order, so errors / unmatched lists / the skipped-line log read
  // exactly as they did when resolution itself was serial.
  for (let i = 0; i < items.length; i++) {
    let item = items[i];
    try {
      // The capper is only created in the transaction below, so its one
      // per-item failure (findOrCreateCapper's own rule) is checked here.
      if (!item.capperName.trim()) throw new Error("Capper name is required.");
      const outcome = outcomes[i];
      if (!outcome.ok) throw outcome.err;
      // The league the league check settled on (the item's own unless it moved the pick): the row is built from it.
      item = { ...item, ...outcome.resolved.league };
      const { leagueHold, opponentHold } = outcome.resolved;

      const {
        homeTeam,
        awayTeam,
        gameTime,
        odds,
        oddsSource,
        posted,
        ev,
        resolvable,
        matched,
        pickedSide,
        mlFavoredSide,
        resolvedGameNumber,
        doubleheaderBothLegsFinal,
        finalHold,
        matchedGame,
        enteredLive,
        farFuture,
        signFix,
        signDoubt,
      } = outcome.resolved;
      // The line did not settle which league's game it is on (league-line-fit.ts): a person chooses. Before the
      // no-game refusal below - the league the pick was read as may have no game at all.
      if (holdFarFuture && leagueHold && item.confirmFarFuture !== true) {
        leagueHeld.push(item.capperName + " - " + item.description + ": " + leagueHold.reason);
        leagueHeldItems.push({ index: i, key: leagueHold.key, options: leagueHold.options });
        onLeagueHeld?.(i, leagueHold);
        continue;
      }
      if (resolvable && !matched) {
        // Don't persist this item at all - homeTeam/awayTeam/gameTime from
        // resolveGameAndOdds are just placeholders when matched is false,
        // and a Pick written with them can never be graded or re-matched
        // later (the real opponent/game time was never actually resolved).
        // A confirmed doubleheader whose every leg is already final gets its
        // own message (nothing left to default to - the pick genuinely needs
        // manual entry) instead of the generic "couldn't match" one, which
        // wrongly implies the schedule lookup itself failed.
        if (doubleheaderBothLegsFinal) {
          doubleheaderBothFinal.push(item.capperName + " - " + item.description);
          logSkip(item, "DOUBLEHEADER_FINAL", "Doubleheader with every leg already final");
          onItemOutcome?.(i, { status: "refused", reason: "doubleheader_final" });
        } else {
          unmatchedGames.push(item.capperName + " - " + item.description);
          logSkip(item, "GAME_UNMATCHED", "No scheduled game matched");
          onItemOutcome?.(i, { status: "refused", reason: "no_game_found" });
        }
        continue;
      }

      if (isInvalidOdds(odds)) {
        // Same rule createPickAction enforces for manual entry (picks.ts),
        // via the shared isInvalidOdds check. odds here is the fully-resolved
        // value (explicit text, real market price, or the -110 default), so
        // this also catches the vanishingly-unlikely case of a market/prop-
        // price lookup itself resolving to 0.
        errors.push(item.capperName + " - " + item.description + ": Odds must be a valid non-zero number.");
        logSkip(item, "INVALID_ODDS", "Odds must be a valid non-zero number (resolved " + odds + ")");
        onItemOutcome?.(i, { status: "refused", reason: "invalid_odds" });
        continue;
      }

      const extractedLine = importLine(item.betType, item.description);
      if (item.betType === "TOTAL" && extractedLine === null && item.inferredLine === undefined) {
        // No number anywhere in this pick's own text, and the client never
        // confirmed an auto-filled market line for it (either it bypassed
        // the confirmation step, or the lookup itself found nothing to
        // propose) - refuse to persist an ungradeable TOTAL pick, same
        // principle as the unmatched-game rejection above.
        unmatchedGames.push(item.capperName + " - " + item.description);
        logSkip(item, "TOTAL_NO_LINE", "TOTAL with no number and no confirmed inferred line");
        onItemOutcome?.(i, { status: "refused", reason: "total_without_line" });
        continue;
      }

      // Re-reads item.description (the same text becoming betDetail below)
      // through the same shared parser parsePickText already used to decide
      // item.betType === "PLAYER_PROP" - never a separate/parallel market
      // detection, same "one function, re-read wherever the structured
      // result is needed" pattern as parseTouchdownProp/grading.ts. Only
      // set on the row being created right now; never used to update any
      // other row.
      // Sport-aware: an NBA pick is read by the NBA parser alone ("over 2.5 assists" is ASSISTS for
      // both leagues, but "over 10.5 rebounds" is nobody else's), and no other sport's pick can be
      // stamped with a basketball market.
      const playerProp = item.betType === "PLAYER_PROP" ? parseAnyPlayerProp(item.description, item.sportName) : null;
      // An NBA prop this app has no market for (triple-double, first basket): no propMarket, but
      // the row still records who it is on.
      const ungradedNbaProp =
        item.betType === "PLAYER_PROP" && !playerProp && item.sportName.toUpperCase() === "NBA" ? parseNbaProp(item.description) : null;

      const row: DedupPickRow = {
        capperName: item.capperName,
        sportName: item.sportName,
        homeTeam,
        awayTeam,
        betType: item.betType,
        betDetail: item.description,
        odds,
        oddsSource,
        ...posted,
        ...ev,
        line: extractedLine ?? item.inferredLine ?? null,
        period: item.period,
        units: item.units,
        gameTime,
        pickedSide,
        mlFavoredSide,
        playerName: playerProp?.playerName ?? ungradedNbaProp?.playerName,
        propMarket: playerProp?.propMarket,
        gameNumber: resolvedGameNumber,
        // Only when true: every other row's insert stays exactly what it was (the column defaults to false).
        ...(enteredLive ? { enteredLive: true } : {}),
        // The capper called it a MAX play (Pick.maxStake): its own Record by stake tile, apart from plain 5u picks.
        ...(isMaxStake(item.raw) ? { maxStake: true } : {}),
        // The wrong-sign check flipped this spread (item.description is already the corrected text): say so on the pick.
        ...(signFix ? { notes: signFix.note } : {}),
        overrideDuplicate: item.overrideDuplicate === true,
        raw: item.raw,
      };
      // Telegram: the game was already over when the line arrived - held for the user to pick the game.
      if (finalHold && onFarFutureHeld) {
        farFutureHeld.push(item.capperName + " - " + item.description + ": game already finished (" + awayTeam + " @ " + homeTeam + ")");
        farFutureHeldIndexes.push(i);
        onFarFutureHeld(i, row, { issue: "finished", nickname: finalHold.nickname, matchedGameId: matchedGame?.id ?? null });
        continue;
      }
      // A slash matchup whose written opponent is not this game's: a person picks the game.
      if (holdFarFuture && opponentHold && item.confirmFarFuture !== true) {
        farFutureHeld.push(item.capperName + " - " + item.description + ": the opponent written is not " + (pickedSide === "HOME" ? awayTeam : pickedSide === "AWAY" ? homeTeam : awayTeam + " @ " + homeTeam));
        farFutureHeldIndexes.push(i);
        onFarFutureHeld?.(i, row, { issue: "opponent", nickname: canonicalNicknames(item)[0] ?? null, matchedGameId: matchedGame?.id ?? null });
        continue;
      }
      // A spread on the other side of the market's number that is not clearly a lost sign, with no real price at its
      // line: a person looks before it is logged.
      if (holdSpreadSign && signDoubt && item.confirmFarFuture !== true) {
        farFutureHeld.push(item.capperName + " - " + item.description + ": " + signDoubt.note);
        farFutureHeldIndexes.push(i);
        onFarFutureHeld?.(i, row, { issue: "spread_sign", nickname: canonicalNicknames(item)[0] ?? null, matchedGameId: matchedGame?.id ?? null, detail: signDoubt.note });
        continue;
      }
      // A game days away is more often the wrong game than an advance post: not saved without the user's yes.
      if (holdFarFuture && farFuture && item.confirmFarFuture !== true) {
        farFutureHeld.push(item.capperName + " - " + item.description + ": " + farFutureWarning(gameTime, Date.now()) + " (" + awayTeam + " @ " + homeTeam + ")");
        farFutureHeldIndexes.push(i);
        onFarFutureHeld?.(i, row, { issue: "far_future", nickname: canonicalNicknames(item)[0] ?? null, matchedGameId: matchedGame?.id ?? null });
        continue;
      }
      toInsert.push(row);
      if (enteredLive) enteredLiveIdx.add(toInsert.length - 1);
      fallback.push(!resolvable);
      toInsertItem.push(i);
    } catch (err) {
      const message = err instanceof Error ? err.message : "failed";
      errors.push(item.capperName + " - " + item.description + ": " + message);
      onItemOutcome?.(i, { status: "refused", reason: "error", detail: message });
    }
  }

  // The single all-or-nothing billing gate for this whole batch - see
  // createPicksWithEntitlementCheck. Nothing above this point has written a
  // Pick row yet.
  // The skipped-line write runs concurrently with the insert so it adds no
  // latency, and never throws (see recordImportSkippedLines), so it can't
  // fail the import. Awaited (not fire-and-forget) so serverless doesn't
  // freeze the function mid-write.
  //
  // insertPicksDeduped is where duplicates are decided - under a per-user
  // lock, in the same transaction as the insert, against the database and the
  // earlier rows of this request. What the review screen flagged is a preview;
  // a duplicate is inserted only if its own row says overrideDuplicate.
  // Cappers and sports are found or created INSIDE that transaction, after the
  // pick-limit gate - a refused or failed import creates neither.
  // If the check (or anything else in the transaction) fails, nothing was
  // inserted: say so rather than throw an opaque server-action error.
  type InsertOutcome = { ok: true; result: DedupInsertResult } | { ok: false; err: unknown };
  const [outcome] = await Promise.all([
    insertPicksDeduped(user.id, toInsert).then(
      (result): InsertOutcome => ({ ok: true, result }),
      (err: unknown): InsertOutcome => ({ ok: false, err })
    ),
    recordImportSkippedLines(user.id, skippedLog),
  ]);
  if (!outcome.ok) {
    console.error("[bulkImportPicksAction] duplicate check / insert failed - nothing imported", outcome.err);
    toInsertItem.forEach((itemIndex) => onItemOutcome?.(itemIndex, { status: "refused", reason: "error", detail: "The import could not be saved" }));
    return {
      success: false,
      error: "The import could not be checked for duplicates and saved, so nothing was imported. Please try again.",
    };
  }
  const result = outcome.result;
  const duplicatesSkipped = result.skippedDuplicates.map((d) => d.capperName + " - " + d.label);
  if (onItemOutcome) {
    if (result.allowed) {
      result.insertedIndexes.forEach((rowIndex, k) =>
        onItemOutcome(toInsertItem[rowIndex], { status: "inserted", pickId: result.created[k].id, row: toInsert[rowIndex], gameMatched: !fallback[rowIndex] })
      );
      for (const d of result.skippedDuplicates) onItemOutcome(toInsertItem[d.index], { status: "refused", reason: "duplicate", detail: d.existingLabel });
    } else {
      toInsertItem.forEach((itemIndex) => onItemOutcome(itemIndex, { status: "refused", reason: "pick_limit", detail: result.message }));
    }
  }

  // Imported picks also go to this user's active pick recipients (pick-recipients.ts). Best-effort and after the
  // source's own commit: it never throws, so it cannot fail or undo this import. Not for the bot API's picks
  // (skipRecipientFanOut).
  let recipientsFailed = 0;
  if (!skipRecipientFanOut && result.allowed && result.created.length > 0) {
    try {
      const delivery = await fanOutImportedPicks(
        user.id,
        result.insertedIndexes.map((rowIndex, k) => ({ row: toInsert[rowIndex], sourcePickId: result.created[k].id }))
      );
      recipientsFailed = delivery.failed;
    } catch (err) {
      // fanOutImportedPicks does not throw; this is a belt for the day it does. The source import is already committed.
      console.error("[pick-recipients] fan-out threw - source import unaffected", err instanceof Error ? err.message : err);
      recipientsFailed = result.created.length;
    }
  }

  // Bust this user's cached Dashboard aggregations by tag (see
  // getDashboardSummary) - revalidatePath does not reliably evict
  // unstable_cache entries.
  revalidateTag(cacheKeys.dashboard(user.id));
  // Picks Pulse: only when a created pick is on today's slate (live-pulse-invalidation.ts).
  if (result.allowed && result.created.length > 0) revalidateLivePulse(user.id, result.insertedIndexes.map((i) => toInsert[i].gameTime));
  // The roster cache holds only capper id / name / colour / favourite, which an import changes only by adding a capper.
  if (result.allowed && result.cappersAdded > 0) revalidateCapperRoster(user.id);
  // No revalidatePath("/dashboard") or ("/cappers") here: in Next 14 that clears the implicit page tag, so EVERY
  // cached read on the next /dashboard or /cappers render (stats pages, layout reads) becomes a blocking rebuild
  // (~4 s on the free Supabase server). Those pages' stats catch up through their 60 s TTL instead
  // (docs/cache-invalidation-contract.md, "Imports and page paths").
  revalidatePath("/picks");

  // One import_runs row for the ops console (best-effort, never throws).
  const fallbackPicks = result.allowed
    ? result.insertedIndexes.flatMap((rowIndex, k) =>
        fallback[rowIndex] ? [{ pickId: result.created[k].id, sport: toInsert[rowIndex].sportName, betDetail: toInsert[rowIndex].betDetail ?? "" }] : []
      )
    : [];
  const picksInserted = result.allowed ? result.created.length : 0;
  await recordImportRun({
    userId: user.id,
    itemsSubmitted: items.length,
    picksInserted,
    skipped: items.length - picksInserted,
    fallbackPicks,
    ambiguity,
  });

  if (!result.allowed) {
    return {
      success: true,
      imported: 0,
      skipped: items.length,
      errors,
      unmatchedGames,
      doubleheaderBothFinal,
      duplicatesSkipped,
      farFutureHeld,
      ...(farFutureHeldIndexes.length > 0 ? { farFutureHeldIndexes } : {}),
      leagueHeld,
      ...(leagueHeldItems.length > 0 ? { leagueHeldItems } : {}),
      enteredLive: [],
      pickLimitBlocked: { message: result.message, remaining: result.remaining },
    };
  }

  return {
    success: true,
    imported: result.created.length,
    skipped: items.length - result.created.length,
    errors,
    unmatchedGames,
    doubleheaderBothFinal,
    duplicatesSkipped,
    farFutureHeld,
    ...(farFutureHeldIndexes.length > 0 ? { farFutureHeldIndexes } : {}),
    leagueHeld,
    ...(leagueHeldItems.length > 0 ? { leagueHeldItems } : {}),
    enteredLive: result.insertedIndexes
      .filter((rowIndex) => enteredLiveIdx.has(rowIndex))
      .map((rowIndex) => toInsert[rowIndex].capperName + " - " + (toInsert[rowIndex].betDetail ?? "")),
    ...(recipientsFailed > 0 ? { recipientsFailed } : {}),
  };
}


// ---- resolving one item to the row it would insert, without inserting ----
//
// For the unattended ingest path: when a pick has to wait for a person, each possible answer is matched to its game
// and priced NOW, and the resulting row is stored with the question, so answering later inserts it directly.
//
// This mirrors the per-item body of importPicksForUser's resolution loop above (same resolveGameAndOdds call, same
// invalid-odds / total-without-line refusals, same prop stamping). It is a separate function on purpose: the manual
// loop is pinned by source-text guards and a parity test, and stays untouched.
//
// Matching happens HERE, at the message's arrival - answering the question later inserts the stored row without
// matching again (ingest-review.ts resolveReviewItem). So a review item approved after its game ended still gets the
// game it matched when the message came in. forceGame (a review row's candidate chip) prices the pick on that game
// instead of matching one.
export type PickRowResolution = { ok: true; row: DedupPickRow } | { ok: false; reason: string };

// Why a matched pick was held for the user to choose its game (the review row's "Log to" chips):
//   finished:   Telegram, the game was already FINAL when the line arrived (resolveGameAndOdds' finalHold).
//   far_future: the game is past its sport's far-future threshold (lib/far-future-game.ts).
// nickname: the team whose games the row lists (canonical, as lookupGame takes it); matchedGameId: the feed id of the
// game the held row was matched to (the row's best match).
//   opponent:   a slash matchup ("Angels/Orioles") matched a game against a team other than the one written.
// detail: the reason line shown on the review row, for a "spread_sign" hold (lib/spread-sign-check.ts signDoubtNote).
export type GameHold = { issue: "finished" | "far_future" | "opponent" | "spread_sign"; nickname: string | null; matchedGameId: string | null; detail?: string };

// The item's team nicknames as matching uses them (curated aliases translated, duplicates dropped).
export function canonicalNicknames(item: Pick<BulkImportItem, "teamNicknames">): string[] {
  return [...new Set(item.teamNicknames.map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n))];
}

// dayRule: the bot API's day rule (API_TOKEN batches' review choices), as in importPicksForUser. Unset elsewhere.
// paidLookups: false turns off the alternate-line and NBA-prop purchases (altLines / buyPropOdds) - the review row's
// extra game chips are priced from what is already cached, never with a paid Odds API call each.
export function createPickRowResolver(
  { realTimeIngest = false, paidLookups = true }: { realTimeIngest?: boolean; paidLookups?: boolean } = {},
  dayRule?: TokenDayRule
): PickRowResolver {
  const getOdds = createRequestOddsLoader();
  const pricing = createPricingOddsLoader(getOdds);
  const resolveRow = async (postedItem: BulkImportItem, forceGame?: ScoreGame): Promise<PickRowResolution> => {
    let item = postedItem;
    try {
      if (!item.capperName.trim()) return { ok: false, reason: "Capper name is required." };
      const r = await resolveGameAndOdds(item, getOdds, {
        retryOnMiss: true,
        altLines: paidLookups,
        buyPropOdds: paidLookups,
        pricing,
        realTimeIngest,
        dayRule,
        forceGame,
      });
      if (r.resolvable && !r.matched) {
        return {
          ok: false,
          reason: r.doubleheaderBothLegsFinal ? "Doubleheader with every leg already final" : "No scheduled game matched",
        };
      }
      if (isInvalidOdds(r.odds)) return { ok: false, reason: "Odds must be a valid non-zero number (resolved " + r.odds + ")" };
      // The bet text the pick was priced at: the wrong-sign check's corrected spread when it flipped one.
      if (r.signFix) item = { ...item, description: r.signFix.description };
      const extractedLine = importLine(item.betType, item.description);
      if (item.betType === "TOTAL" && extractedLine === null && item.inferredLine === undefined) {
        return { ok: false, reason: "TOTAL with no number and no confirmed inferred line" };
      }
      const playerProp = item.betType === "PLAYER_PROP" ? parseAnyPlayerProp(item.description, item.sportName) : null;
      const ungradedNbaProp =
        item.betType === "PLAYER_PROP" && !playerProp && item.sportName.toUpperCase() === "NBA" ? parseNbaProp(item.description) : null;
      return {
        ok: true,
        row: {
          capperName: item.capperName,
          // The league check's league (the item's own unless it moved the pick; never moved for a chosen league).
          sportName: r.league.sportName,
          homeTeam: r.homeTeam,
          awayTeam: r.awayTeam,
          betType: item.betType,
          betDetail: item.description,
          odds: r.odds,
          oddsSource: r.oddsSource,
          ...r.posted,
          ...r.ev,
          line: extractedLine ?? item.inferredLine ?? null,
          period: item.period,
          units: item.units,
          gameTime: r.gameTime,
          pickedSide: r.pickedSide,
          mlFavoredSide: r.mlFavoredSide,
          playerName: playerProp?.playerName ?? ungradedNbaProp?.playerName,
          propMarket: playerProp?.propMarket,
          gameNumber: r.resolvedGameNumber,
          ...(r.enteredLive ? { enteredLive: true } : {}),
          ...(isMaxStake(item.raw) ? { maxStake: true } : {}),
          ...(r.signFix ? { notes: r.signFix.note } : {}),
          overrideDuplicate: false,
          raw: item.raw,
        },
      };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message.slice(0, 200) : "failed" };
    }
  };
  // declare: the rows this resolver will be asked for, before the first one (declareImportItems). A row it was not
  // told about - or a chip's forced game - is priced through a fallback read.
  return Object.assign(resolveRow, { declare: (items: Pick<ResolvableItem, "sportName" | "teamNicknames">[]) => declareImportItems(getOdds, items) });
}

export type PickRowResolver = ((item: BulkImportItem, forceGame?: ScoreGame) => Promise<PickRowResolution>) & {
  declare: (items: Pick<ResolvableItem, "sportName" | "teamNicknames">[]) => void;
};
