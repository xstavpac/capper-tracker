// What the server knows about the picks on a Parlay slip. The slip itself
// lives in the browser (parlay-pool-context.tsx), so everything it sends is
// only a list of pick ids to look up here: the rows are read scoped to the
// signed-in user, and each pick's game - its teams, its id and above all its
// real kickoff - comes from the same Live board the pick was added from
// (getLiveBoardData), never from the client and never from the pick row's own
// gameTime. That stored time is the game's start only when the import matched
// a game; when it didn't, it is the import time.
import type { Capper, Pick } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { LIVE_SPORTS } from "@/server/data/odds";
import { getLiveBoardData, getLiveBoardGames, type LiveBoardData, type LiveBoardGames } from "@/server/data/live-board-picks";
import { assignPicksToNearestGame, matchPicksPerBoardGame, pickTeamsMatchCard } from "@/server/data/picks";
import { toExpanderPick, gameStatusFor } from "@/server/data/expander-pick";
import type { GeneratorPick } from "@/lib/parlay/auto-generate";
import { OFF_BOARD_GAME_PREFIX, hasKickedOff, isGameOver, type GameFeedStatus } from "@/lib/parlay/game-over";
import type { GameLiveState } from "@/lib/parlay/game-progress";
import type { SlipPickState } from "@/server/actions/parlay-slip";
import { findBoardGameForPick } from "@/lib/parlay/off-board-game";
import { MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";
import { SPORT_LABEL_TO_KEY } from "@/lib/sport-seasons";
import { getCapperRoster, loadCapperRoster } from "@/server/data/capper-roster";
import { getViewerScope, isSharedRow, pickScopeWhere, type ViewerScope } from "@/server/data/viewer-scope";

export type SlipPickRow = Pick & { capper: Capper; sport: { name: string } };

// An id that isn't a pick this user can read (someone else's, deleted, made up) is
// simply absent from the result. A private client under live reads (viewer-scope.ts) can put the source's picks
// from their window on a slip, as they see them on the Live board; those rows carry the capper as the client's
// roster has it (the client's own favorite mark, no colour or notes of the source's).
// `scope` is for tests only; production resolves it from the account.
export async function getOwnedSlipPickRows(userId: string, pickIds: string[], scope?: ViewerScope): Promise<SlipPickRow[]> {
  if (pickIds.length === 0) return [];
  const viewer = scope ?? (await getViewerScope(userId));
  // Never an MLP (lib/mlp.ts): it is one bet on several games, never a slip item or a generated leg.
  const rest = { id: { in: pickIds }, betType: { not: "MLP" as const } };
  const rows = await prisma.pick.findMany({
    where: viewer.shared ? { AND: [pickScopeWhere(viewer), rest] } : { userId, ...rest },
    include: { capper: true, sport: { select: { name: true } } },
  });
  if (!viewer.shared || !rows.some((r) => isSharedRow(viewer, r.userId))) return rows;
  const roster = new Map((scope ? await loadCapperRoster(userId, scope) : await getCapperRoster(userId)).map((c) => [c.id, c]));
  return rows.map((r) => {
    if (!isSharedRow(viewer, r.userId)) return r;
    const c = roster.get(r.capperId);
    return { ...r, capper: { ...r.capper, name: c?.name ?? r.capper.name, colorTag: c?.colorTag ?? null, isFavorite: c?.isFavorite ?? false, notes: null } };
  });
}

export type SlipBoard = { key: string; label: string; board: LiveBoardData };

function liveSportFor(row: SlipPickRow) {
  return LIVE_SPORTS.find((s) => s.label.toLowerCase() === row.sport.name.toLowerCase());
}

// One board per league among `rows`. Sequential, not Promise.all: each
// league's board load runs its own picks query, and firing all of them at
// once is the connection-pool pressure getPicksForGames' own comment warns
// about.
// `alsoLeagues` (Live league labels) adds boards no row needs - a slip game
// item's league, or the leagues Build from slip fills from.
// `pickStats` (run trace only) is filled per league label with the rows each board read and matched.
export async function loadSlipBoards(
  userId: string,
  rows: SlipPickRow[],
  alsoLeagues: string[] = [],
  pickStats?: Record<string, { fetched: number; matched: number }>
): Promise<SlipBoard[]> {
  const boards: SlipBoard[] = [];
  for (const sport of LIVE_SPORTS) {
    if (!rows.some((r) => liveSportFor(r) === sport) && !alsoLeagues.includes(sport.label)) continue;
    if (pickStats) pickStats[sport.label] = { fetched: 0, matched: 0 };
    boards.push({ key: sport.key, label: sport.label, board: await getLiveBoardData(userId, sport.key, sport.label, pickStats?.[sport.label]) });
  }
  return boards;
}

// The slip's state check (getSlipPickStatesAction) needs, per pending pick, only
// the game the board would put it on: its id, real kickoff and feed status. It
// used to load each league's whole board (getLiveBoardData), which reads every
// one of the user's picks in that board's time window (~140 rows) just to find
// the few on the slip - on every page load and tab focus (>= 60 s apart) while
// the slip holds a pending pick. Now it loads the board's games only and places
// the slip's own rows with the board's matcher (matchPicksToBoardGames - the same
// per-pick decision getPicksForGames makes, so the card is the same).
// slip-state-board-parity-acceptance-test.ts holds the two to the same answer.
export type SlipGameBoard = { key: string; label: string; board: LiveBoardGames };
export type SlipBoardGame = { gameId: string; gameTime: string; gameStatus: GameFeedStatus | null };

// One picks-free board per league among `rows`. Sequential, like loadSlipBoards.
export async function loadSlipGameBoards(rows: SlipPickRow[]): Promise<SlipGameBoard[]> {
  const boards: SlipGameBoard[] = [];
  for (const sport of LIVE_SPORTS) {
    if (!rows.some((r) => liveSportFor(r) === sport)) continue;
    boards.push({ key: sport.key, label: sport.label, board: await getLiveBoardGames(sport.key) });
  }
  return boards;
}

// Each row's board game (by pick id), as picksOnBoards would report it from the
// full board. A row whose league has no board, or that matches no card, is absent.
// `cardHasTeamNamedPick` (picks.ts in production) answers the one question only the
// whole window could: a card that reached one of these rows by nickname alone would
// have skipped its nickname fallback on the board if ANY of the user's picks named
// its teams - then the row is not on that card there either.
export async function slipPicksOnGameBoards(
  boards: SlipGameBoard[],
  rows: SlipPickRow[],
  cardHasTeamNamedPick: (label: string, card: SlipGameBoard["board"]["cards"][number]) => Promise<boolean>
): Promise<Map<string, SlipBoardGame>> {
  const found = new Map<string, SlipBoardGame>();
  for (const { key, label, board } of boards) {
    const own = rows.filter((r) => liveSportFor(r)?.label === label);
    if (own.length === 0) continue;
    const perGame = matchPicksPerBoardGame(own, label, board.cards);
    for (let gi = 0; gi < perGame.length; gi++) {
      const card = board.cards[gi];
      // Matched by nickname: the slip's own rows named no card team (else the
      // fallback would not have run), so only the rest of the window can.
      if (perGame[gi].some((p) => !pickTeamsMatchCard(p, card, key)) && (await cardHasTeamNamedPick(label, card))) perGame[gi] = [];
    }
    assignPicksToNearestGame(perGame, board.cards).forEach((picks, gameIndex) => {
      const game = board.odds[gameIndex];
      for (const p of picks) {
        found.set(p.id, { gameId: game.id, gameTime: game.commenceTime, gameStatus: gameStatusFor(board.scores, game, key) });
      }
    });
  }
  return found;
}

// getSlipPickStatesAction's answer for every row (pure): the board game's kickoff
// and feed status when the pick is on a card, else the row's own time while it is
// still ahead.
export function slipPickStatesFrom(
  rows: SlipPickRow[],
  onBoard: Map<string, SlipBoardGame>,
  liveStates: Map<string, GameLiveState>,
  now: Date
): Record<string, SlipPickState> {
  const out: Record<string, SlipPickState> = {};
  for (const r of rows) {
    const board = onBoard.get(r.id);
    const kickoff = board?.gameTime ?? (hasKickedOff(r.gameTime.toISOString(), now) ? null : r.gameTime.toISOString());
    const gameStatus = board?.gameStatus ?? null;
    out[r.id] = {
      status: r.status,
      odds: r.odds,
      kickoff,
      gameStatus,
      over: kickoff === null ? null : isGameOver({ gameTime: kickoff, gameStatus }, now),
      liveState: board ? (liveStates.get(board.gameId) ?? null) : null,
    };
  }
  return out;
}

// Each wanted pick as the board shows it, under the game the board put it on.
// Its gameTime is that game's commenceTime - the real kickoff. A pick the
// board has no game for is absent.
export function picksOnBoards(boards: SlipBoard[], pickIds: Iterable<string>): Map<string, GeneratorPick> {
  const wanted = new Set(pickIds);
  const found = new Map<string, GeneratorPick>();
  for (const { board } of boards) {
    for (const picks of board.expanderPicksByGame) {
      for (const p of picks) {
        if (wanted.has(p.pickId) && typeof p.datePosted === "string") found.set(p.pickId, p as GeneratorPick);
      }
    }
  }
  return found;
}

// A pick the board has no pick-to-game match for, built from its own row: its
// stored teams and time stand in for the game's. Given the boards, it is first
// keyed to the real game by teams and time (findBoardGameForPick), so the
// generator's max legs per game and same-game rules count it against that game.
// Only with no such game does it get an id of its own ("pick:<id>"), never taken
// for the same game as another leg's, and no board game offers it an alternate.
export function offBoardSlipPick(row: SlipPickRow, boards: SlipBoard[] = []): GeneratorPick {
  const sport = liveSportFor(row);
  const board = boards.find((b) => b.label === sport?.label);
  const real = board ? findBoardGameForPick(row, board.board.odds, SPORT_LABEL_TO_KEY[board.label], MAX_GAME_TIME_DRIFT_MS) : null;
  return toExpanderPick(
    row,
    real
      ? { id: real.id, homeTeam: real.homeTeam, awayTeam: real.awayTeam, commenceTime: real.commenceTime }
      : { id: OFF_BOARD_GAME_PREFIX + row.id, homeTeam: row.homeTeam, awayTeam: row.awayTeam, commenceTime: row.gameTime.toISOString() },
    sport?.key ?? "",
    sport?.label ?? row.sport.name,
    real && board ? gameStatusFor(board.board.scores, real, SPORT_LABEL_TO_KEY[board.label]) : null
  );
}
