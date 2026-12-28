// Shared odds+picks assembly for any caller that needs the /live board's
// game list paired with its matched, classified picks (ExpanderPick[] per
// game) - currently live/page.tsx (Feed/Grid), the Auto-Generate parlay
// action (parlay-generator.ts), and the pool Auto Hedge/Contrarian action
// (parlay-pool-generator.ts). Split out of live/page.tsx rather than
// duplicated: every caller needs the exact same cutoff-scoped odds slate,
// the same carried-over still-live-from-yesterday games, and the same
// per-pick team-group/color classification, and drift between copies of
// that logic would show up as picks appearing for one caller but not
// another for the same game. The per-pick mapping itself is toExpanderPick
// (expander-pick.ts).
//
// Deliberately excludes anything page-specific: Board Pulse's fixed
// today-only slate, the sport-category breakdown panel, and Grid's
// selection resolution all stay in live/page.tsx, since the other callers
// have no equivalent for any of them.
import {
  getBoardOddsForSport,
  getYesterdayOddsForSport,
  getClientScoresForSport,
  type OddsGame,
  type ScoreGame,
} from "@/server/data/odds";
import { getPicksForGames, type BoardPickRow } from "@/server/data/picks";
import { toExpanderPick, gameStatusFor } from "@/server/data/expander-pick";
import { type ExpanderPick } from "@/components/live/game-picks-expander";
import { slateCutoffKey } from "@/components/live/live-scoreboard-ordering";
import { easternDateKey } from "@/lib/dates";
import { dropPhantomCards } from "@/lib/live-board-dedup";

export type LiveBoardData = {
  odds: OddsGame[];
  scores: ScoreGame[];
  expanderPicksByGame: ExpanderPick[][];
};

// The board's games without any picks: the cards (odds, phantom cards dropped),
// the score feed, and each card as the pick matcher sees it (`cards`, same order
// as `odds`). No picks read - the Parlay slip's state check places its own
// picks on these (slipPicksOnGameBoards) instead of reading the window.
export type LiveBoardGames = {
  odds: OddsGame[];
  scores: ScoreGame[];
  cards: { homeTeam: string; awayTeam: string; commenceTime: Date; gameNumber: number | null }[];
};

export async function getLiveBoardData(
  userId: string,
  activeSport: string,
  sportLabel: string,
  // Diagnostics only (run trace): see getPicksForGames.
  pickStats?: { fetched: number; matched: number },
  // How the score feed is read. The shared cache (getClientScoresForSport) by default; the /live page passes
  // getFreshClientScoresForSport so a first open after a quiet stretch never paints old scores.
  readScores: (sportKey: string) => Promise<ScoreGame[]> = getClientScoresForSport
): Promise<LiveBoardData> {
  const games = await getLiveBoardGames(activeSport, readScores);
  const matchedPicksByGame = await getPicksForGames(userId, sportLabel, games.cards, pickStats);
  return assembleLiveBoardData(games, matchedPicksByGame, activeSport, sportLabel);
}

// Each card's matched picks as the board renders them. Pure.
export function assembleLiveBoardData(
  { odds, scores }: LiveBoardGames,
  matchedPicksByGame: BoardPickRow[][],
  activeSport: string,
  sportLabel: string
): LiveBoardData {
  const expanderPicksByGame: ExpanderPick[][] = matchedPicksByGame.map((matchedPicks, gameIndex) =>
    matchedPicks.map((p) => toExpanderPick(p, odds[gameIndex], activeSport, sportLabel, gameStatusFor(scores, odds[gameIndex], activeSport)))
  );
  return { odds, scores, expanderPicksByGame };
}

export async function getLiveBoardGames(
  activeSport: string,
  readScores: (sportKey: string) => Promise<ScoreGame[]> = getClientScoresForSport
): Promise<LiveBoardGames> {
  const [allOdds, yesterdayOdds, scores] = await Promise.all([
    getBoardOddsForSport(activeSport),
    getYesterdayOddsForSport(activeSport),
    // The browser-bound view: `scores` is returned to live/page.tsx, which
    // hands it to client components as props.
    readScores(activeSport),
  ]);

  // Same board-slate scoping as live/page.tsx: the next slate (today plus a
  // few lookahead days), plus any still-live carry-over from yesterday's
  // snapshot. See that file's comment for the full rationale.
  const todayKey = easternDateKey(new Date());
  const cutoffKey = slateCutoffKey(
    allOdds.map((g) => g.commenceTime),
    todayKey
  );
  const boardOdds = allOdds.filter((g) => easternDateKey(new Date(g.commenceTime)) <= cutoffKey);
  const boardGameIds = new Set(boardOdds.map((g) => g.id));
  // Drop phantom cards (an Odds API event with no schedule-feed game, next to a
  // same-teams same-day sibling that has one) BEFORE pick matching and before
  // returning, so picks, Board Pulse and the parlay generators all see the
  // cleaned list. Rule and rationale: lib/live-board-dedup.ts.
  const { games: odds, scheduleGames } = dropPhantomCards(
    [...boardOdds, ...yesterdayOdds.filter((g) => !boardGameIds.has(g.id))],
    scores
  );

  const cards = odds.map((game, i) => ({
    homeTeam: game.homeTeam,
    awayTeam: game.awayTeam,
    commenceTime: new Date(game.commenceTime),
    // MLB doubleheader leg, when the schedule feed assigned this card one;
    // null for a single game ("N") so it can never exclude a card.
    gameNumber: scheduleGames[i]?.doubleHeaderStatus === "N" ? null : (scheduleGames[i]?.gameNumber ?? null),
  }));

  return { odds, scores, cards };
}
