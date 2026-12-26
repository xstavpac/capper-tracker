// Pure filter + sort for the Live tab's game list, split out of
// live-scoreboard.tsx so it can be exercised directly
// (live-scoreboard-ordering-acceptance-test.ts) without rendering React or
// mocking the two external score APIs.
//
// RENDER-ONLY. This intentionally drops finished games (rule 1 below), so its
// output must never be the source for Board Pulse or any other "full day's
// slate" calculation. Feeding orderBoardGames' result to Board Pulse made
// "expected upsets today" shrink through the day as games finalized - it
// regressed once already ("Drop finished games from the Live board entirely")
// and was fixed by sourcing the pulse from a fixed today-scoped slate built off
// the odds snapshot in live/page.tsx (boardPulseOdds). If you need every game
// for the day regardless of status, start from that, not from sortedGames.
//
// Three rules, in order:
//
//  1. Visibility - once a game goes Final it drops off the board entirely,
//     whether it started today or was carried over from last night's odds
//     snapshot. The Live tab is for games you can still watch or bet; final
//     scores are already carried separately by the live score ticker, and a
//     full slate of finished games grouped at the bottom was just clutter. A
//     game that starts today is kept until it goes Final. A game carried onto
//     today's board from a past odds snapshot (its start date is before
//     `todayKey`) is kept:
//       - while its matched score is "live", however long that takes
//         (overtime, extra innings, a delay) - only an explicit Final ends it;
//       - otherwise (no score matched to it at all, or one that still says
//         it hasn't started) until UNMATCHED_CARRYOVER_VISIBLE_HOURS after
//         kickoff. Before this bound existed the rule was "live or gone", so a
//         game whose score never matched (a cross-source team-name mismatch)
//         vanished at midnight ET mid-game - San Jose State vs Wyoming,
//         2026-10-09, during overtime.
//
//  2. Order - live games (0) sort above not-yet-started games (1). Within a
//     tier, soonest start time first. This is what keeps a still-live early
//     game above a later game that hasn't started, rather than ordering
//     purely by start time.
//
//  3. Forward window - the board shows the next slate only, not every future
//     game a sportsbook has posted a line for. getOddsForSport has no upper
//     date bound and the Odds API posts NFL/NCAAF lines a full week (and the
//     odd marquee matchup months) ahead, so without this the board ran to
//     late November. "Next slate" is the earliest still-upcoming game's
//     Eastern day plus SLATE_LOOKAHEAD_DAYS - wide enough to keep a
//     Thursday-through-Monday football week, or a full college weekend,
//     together on one board, and to still show *something* on an off-day
//     (the anchor is the next game day, not today).
import { matchScoreEitherWay } from "@/lib/score-orientation";
import { easternDateKey, addDaysToDateKey, closestByTime } from "@/lib/dates";
import { teamNamesMatch } from "@/lib/team-name-match";
import type { ScoreGame } from "@/server/data/odds";

type OrderableGame = { game: { commenceTime: string }; score?: Pick<ScoreGame, "status"> };

// Client-safe duplicate of server/data/odds.ts's matchScoreToGame - that
// module has a module-level prisma import, which a "use client" component
// must never pull in even transitively (odds.ts itself is fine server-side;
// the risk is only in crossing into the client bundle). Shared here (a pure,
// client-safe module already) rather than re-duplicated per client component
// - both live-scoreboard.tsx and the Grid Live board import this same
// copy instead of each carrying their own.
//
// teamNamesMatch, not ===, exactly like the server copy: `scores` is
// score-source-spelled (ESPN) and `game` is odds-source-spelled (The Odds
// API). This copy used === until 2026-10, so the two disagreed for every team
// the sources spell differently (live-matcher-parity-acceptance-test.ts now
// holds them together). Pass sportKey so the league's alias rows apply.
export function matchScoreToGame(
  scores: ScoreGame[],
  game: { homeTeam: string; awayTeam: string; commenceTime: string },
  sportKey?: string
): ScoreGame | undefined {
  // Either orientation (neutral-site games: see score-orientation.ts); a reversed feed game comes
  // back mirrored so its home/away fields match the card's.
  return matchScoreEitherWay(scores, game, sportKey, (c, start) => closestByTime(c, (s) => new Date(s.commenceTime).getTime(), start));
}

// One team's score string off a matched ScoreGame, or null. `scores[].name` is
// score-source-spelled and `teamName` comes from the odds game, so this needs
// the same cross-source comparison as the match itself - with === a matched
// game still rendered a blank score for the team the sources spell differently.
export function teamScore(
  score: { scores: { name: string; score: string }[] | null } | null | undefined,
  teamName: string,
  sportKey?: string
): string | null {
  return score?.scores?.find((s) => teamNamesMatch(s.name, teamName, sportKey))?.score ?? null;
}

// How long after kickoff a carried-over game with no live score to go on stays
// on the board (rule 1). Long enough to cover any real game plus overtime and
// a delay; short enough that a postponed or never-matched game from last
// night is gone by morning.
export const UNMATCHED_CARRYOVER_VISIBLE_HOURS = 8;

export const SLATE_LOOKAHEAD_DAYS = 4;

// Only two tiers now that Final games are filtered out entirely (rule 1):
// live on top, everything not-yet-started below.
function statusRank(status: ScoreGame["status"] | undefined): number {
  return status === "live" ? 0 : 1;
}

// The last Eastern calendar day (inclusive, "YYYY-MM-DD") the board should
// show: the earliest game starting on or after `todayKey`, plus
// `lookaheadDays`. With no upcoming games it anchors on `todayKey` itself, so
// callers still get a sane bound rather than everything. Pure - exported so
// the server page can pre-scope its game list (and its pick-matching) to the
// same window the client renders.
export function slateCutoffKey(
  commenceTimes: string[],
  todayKey: string,
  lookaheadDays: number = SLATE_LOOKAHEAD_DAYS
): string {
  const anchorKey = commenceTimes
    .map((t) => easternDateKey(new Date(t)))
    .filter((k) => k >= todayKey)
    .sort()[0];
  return addDaysToDateKey(anchorKey ?? todayKey, lookaheadDays);
}

// The default display scope (BoardScopeOptions below): games that are live, or dated today or
// earlier in Eastern time (a still-live carry-over from last night counts as "earlier"). Applied
// to the already-windowed, Final-free list, so it only ever narrows what orderBoardGames shows.
function isTodayOrLive<T extends OrderableGame>({ game, score }: T, todayKey: string): boolean {
  return score?.status === "live" || easternDateKey(new Date(game.commenceTime)) <= todayKey;
}

// `todayOnly` is the Live tab's default display scope: today's and live games, with the rest of
// the lookahead window behind a "See more" toggle (live-list-scope.tsx). It is a DISPLAY filter
// only - the server still loads, and matches picks against, the whole window. If nothing is left
// in that scope AFTER Finals are removed (a Tuesday with the next game Thursday, or today's last
// game just ended) the whole window shows instead of an empty board. Omitted/false = the full
// window, exactly as before.
export type BoardScopeOptions = {
  todayOnly?: boolean;
  // The Slate Bar's ?status= deep link: only live games, or only games not started yet. Unlike
  // todayOnly it never falls back to the unfiltered list - an empty answer is a real answer.
  status?: BoardStatusFilter;
};
export type BoardStatusFilter = "live" | "pending";

// Reads the ?status= query param; anything but the two known values means no filter.
export function parseBoardStatusFilter(raw: string | undefined | null): BoardStatusFilter | null {
  return raw === "live" || raw === "pending" ? raw : null;
}

function matchesStatusFilter<T extends OrderableGame>({ score }: T, status: BoardStatusFilter): boolean {
  return status === "live" ? score?.status === "live" : !score || score.status === "preview";
}

// How many games the default scope is hiding behind "See more": 0 when the scope shows the whole
// window anyway (nothing hidden, or the empty-scope fallback above).
export function hiddenLaterGameCount<T extends OrderableGame>(games: T[], todayKey: string, now: Date = new Date(), status?: BoardStatusFilter): number {
  return orderBoardGames(games, todayKey, now, { status }).length - orderBoardGames(games, todayKey, now, { todayOnly: true, status }).length;
}

// `todayKey` is passed in (not read from the clock here) so the caller
// controls it - the component passes easternDateKey(new Date()) fresh on
// every render, tests pass a fixed day. `now` is only read for the unmatched
// carry-over bound (rule 1); tests pass a fixed instant.
export function orderBoardGames<T extends OrderableGame>(
  games: T[],
  todayKey: string,
  now: Date = new Date(),
  scope: BoardScopeOptions = {}
): T[] {
  const cutoffKey = slateCutoffKey(
    games.map(({ game }) => game.commenceTime),
    todayKey
  );
  const unmatchedCarryoverMs = UNMATCHED_CARRYOVER_VISIBLE_HOURS * 60 * 60 * 1000;

  const windowed = games.filter(({ game, score }) => {
    if (score?.status === "final") return false; // finished - off the board entirely; the score ticker still carries the final
    const start = new Date(game.commenceTime);
    const key = easternDateKey(start);
    if (key > cutoffKey) return false; // a later slate the book merely has early lines for
    if (key >= todayKey) return true; // today onward
    if (score?.status === "live") return true; // a still-live carry-over - stays until its score says Final
    return now.getTime() - start.getTime() < unmatchedCarryoverMs; // a carry-over with no live score to go on
  });
  const scoped = scope.todayOnly ? windowed.filter((g) => isTodayOrLive(g, todayKey)) : windowed;
  const unfiltered = scoped.length > 0 ? scoped : windowed;
  const visible = scope.status ? unfiltered.filter((g) => matchesStatusFilter(g, scope.status as BoardStatusFilter)) : unfiltered;

  return [...visible].sort((a, b) => {
    const rankDiff = statusRank(a.score?.status) - statusRank(b.score?.status);
    if (rankDiff !== 0) return rankDiff;
    return new Date(a.game.commenceTime).getTime() - new Date(b.game.commenceTime).getTime();
  });
}

// Today's finished games, for the Games list's "Finals" chip (grid-live-game-list.tsx). orderBoardGames
// keeps Finals off the board itself (rule 1); this is the same games and scores, read back out, so the
// chip costs no new query or poll. Today = the game's Eastern start date, the same day key the board and
// Board Pulse use; earliest start first. Empty under a ?status= filter (the caller passes none then).
export function todaysFinalGames<T extends OrderableGame>(games: T[], todayKey: string): T[] {
  return games
    .filter(({ game, score }) => score?.status === "final" && easternDateKey(new Date(game.commenceTime)) === todayKey)
    .sort((a, b) => new Date(a.game.commenceTime).getTime() - new Date(b.game.commenceTime).getTime());
}
