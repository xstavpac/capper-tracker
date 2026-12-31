// The "Log to" chips of a Needs review row whose question is which GAME a pick belongs to (questionType
// FAR_FUTURE_GAME - both "Game already finished today" and "Game is N days away" rows). Built ONCE, when the pick is
// held (or, for a row held before 2026-12-02, the first time the queue shows it) and stored in the item's options, so
// rendering never fetches anything. Every chip's choice carries its own priced pick, so one click inserts it.
//
// Candidates: every game for the pick's team from the start of the day the pick was received through the later of
// the game it was matched to and the team's next game after that day - oldest first, with the best match moved to
// the front. Best match: the game the shared resolver matched (the held row's game); for a row held before the fix,
// the team's game on the received day when it has one (what the resolver says now), else the held game.
import { easternDateKey } from "@/lib/dates";
import type { SingleBetType } from "@/lib/mlp";
import { looksLikeResultPost, RESULT_POST_NOTE } from "@/lib/result-post";
import { sideForNickname } from "@/lib/team-name-match";
import { teamShortName } from "@/lib/team-abbreviations";
import { findGroupingNickname } from "@/lib/parse-catalog";
import { ncaabShortName } from "@/lib/college-teams";
import { pickRowToStored, type ReviewChoice, type ReviewOptions, type StoredPick } from "@/lib/ingest-review-options";
import {
  LIVE_SPORTS,
  candidateToScoreGame,
  listTeamCandidateGames,
  type ScoreGame,
  type TeamCandidateGame,
} from "@/server/data/odds";
import { canonicalNicknames, type BulkImportItem, type GameHold, type PickRowResolution } from "@/server/data/bulk-import-core";
import type { DedupPickRow } from "@/server/data/pick-dedup";

// The most chips a row shows before "Other game…".
export const MAX_GAME_CANDIDATES = 5;

const TWIN_MS = 6 * 3600000;

// What a game chip needs to draw itself: the game, which side of it the pick's team is (null for a total / prop), and
// whether it is the best match.
// homeShort / awayShort: the chip's team names ("BOS", "UMBC").
export type ReviewGameCandidate = TeamCandidateGame & { teamSide: "HOME" | "AWAY" | null; best: boolean; homeShort: string; awayShort: string };

// A team as a chip names it: a pro team's abbreviation ("BOS"), a college team's school without its mascot
// ("UMBC Retrievers" -> "UMBC"), else the full name.
export function chipTeamName(fullName: string, sportName: string): string {
  const pro = teamShortName(fullName);
  if (pro !== fullName) return pro;
  const school = ncaabShortName(fullName);
  if (school) return school;
  const nickname = findGroupingNickname(fullName, sportName);
  if (nickname && fullName.toLowerCase().endsWith(" " + nickname.toLowerCase()) && fullName.length > nickname.length + 1) {
    return fullName.slice(0, fullName.length - nickname.length - 1);
  }
  return fullName;
}

// Stored as options.game on a game-choice row.
export type ReviewGameInfo = {
  // spread_sign: the game is right but the spread's sign may not be (bulk-import-core.ts holdSpreadSign) - the reason is
  // the first line of notes.
  issue: "finished" | "far_future" | "opponent" | "spread_sign";
  // Extra lines under the issue ("Looks like a result post").
  notes: string[];
  // When the pick was received (the row's createdAt for an old row): the candidate window starts on its Eastern day.
  receivedAt: string;
  // The import item, for pricing a game picked through "Other game…". Absent on a row held before the fix (rebuilt
  // from the stored pick - itemFromStoredPick).
  item?: StoredItem;
  // Best match first, then oldest first. choices[k] is the chip for candidates[k] (id "game:<candidate id>").
  candidates: ReviewGameCandidate[];
};

export type StoredItem = Omit<BulkImportItem, "overrideDuplicate" | "confirmFarFuture">;

export type RowResolver = (item: BulkImportItem, forceGame?: ScoreGame) => Promise<PickRowResolution>;
export type CandidateLister = typeof listTeamCandidateGames;

export const gameChoiceId = (gameId: string) => "game:" + gameId;

const sportKeyOf = (sportName: string) => LIVE_SPORTS.find((s) => s.label.toUpperCase() === sportName.toUpperCase())?.key;

const sameGame = (a: { homeTeam: string; awayTeam: string; commenceTime: string }, b: { homeTeam: string; awayTeam: string; gameTime: Date | string }) =>
  ((a.homeTeam === b.homeTeam && a.awayTeam === b.awayTeam) || (a.homeTeam === b.awayTeam && a.awayTeam === b.homeTeam)) &&
  Math.abs(Date.parse(a.commenceTime) - new Date(b.gameTime).getTime()) <= TWIN_MS;

// The item a pick held before the fix is priced from on another game: its own stored fields, with the picked team's
// full name as the nickname (or both teams for a total / prop, which have no side).
export function itemFromStoredPick(p: StoredPick, lineText: string): StoredItem {
  const team = p.pickedSide === "HOME" ? p.homeTeam : p.pickedSide === "AWAY" ? p.awayTeam : null;
  const text = (p.betDetail ?? lineText).toLowerCase();
  const totalSide = /\bover\b|\bo\s?\d/.test(text) ? "over" : /\bunder\b|\bu\s?\d/.test(text) ? "under" : undefined;
  return {
    capperName: p.capperName,
    sportName: p.sportName,
    description: p.betDetail ?? lineText,
    // A review row is always one game's pick: the unattended import never stores an MLP (it holds those lines).
    betType: p.betType as SingleBetType,
    odds: p.odds,
    hasExplicitOdds: p.oddsSource === "STATED",
    ...(totalSide && (p.betType === "TOTAL" || p.betType === "TEAM_TOTAL") ? { totalSide } : {}),
    teamNicknames: team ? [team] : [p.homeTeam, p.awayTeam],
    units: p.units,
    period: p.period ?? "FULL_GAME",
    ...(p.line !== null && p.line !== undefined && p.betType === "TOTAL" ? { inferredLine: p.line } : {}),
    gameNumber: null,
    raw: p.raw ?? lineText,
  };
}

const toItem = (s: StoredItem): BulkImportItem => ({ ...s, overrideDuplicate: false });

// Picks the chips: games on the received day, then later ones up to the later of the held game and the team's first
// game after that day. The held game is always included (added from the row when no feed lists it).
export function selectCandidates(all: TeamCandidateGame[], held: DedupPickRow, receivedDay: string, heldGameId: string | null): TeamCandidateGame[] {
  const dayOf = (g: TeamCandidateGame) => easternDateKey(new Date(g.commenceTime));
  const list = [...all];
  const heldIdx = list.findIndex((g) => (heldGameId !== null && g.id === heldGameId) || sameGame(g, held));
  if (heldIdx < 0) {
    list.push({ id: heldGameId ?? "held", homeTeam: held.homeTeam, awayTeam: held.awayTeam, commenceTime: held.gameTime.toISOString(), status: "preview" });
    list.sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime));
  }
  const firstLater = list.find((g) => dayOf(g) > receivedDay);
  const through = Math.max(held.gameTime.getTime(), firstLater ? Date.parse(firstLater.commenceTime) : 0);
  return list.filter((g) => dayOf(g) >= receivedDay && Date.parse(g.commenceTime) <= through);
}

// Builds the options of a game-choice row. heldRow: the pick as the import matched and priced it (it becomes the
// best match's choice when that is its game). The other chips are priced on their own game through `resolve`.
export async function buildGameChoiceOptions(args: {
  item: StoredItem;
  heldRow: DedupPickRow;
  hold: GameHold;
  receivedAt: Date;
  resolve: RowResolver;
  // A row held before the fix: the best match is recomputed (the received day's game when there is one).
  legacy?: boolean;
  listCandidates?: CandidateLister;
}): Promise<ReviewOptions & { game: ReviewGameInfo }> {
  const { item, heldRow, hold, receivedAt, resolve, legacy = false, listCandidates = listTeamCandidateGames } = args;
  const receivedDay = easternDateKey(receivedAt);
  const sportKey = sportKeyOf(item.sportName);
  const nickname = hold.nickname ?? canonicalNicknames(item)[0] ?? null;
  const all =
    sportKey && nickname
      ? await listCandidates(sportKey, nickname, receivedDay, new Date(receivedAt.getTime() + 8 * 24 * 3600000)).catch(() => [] as TeamCandidateGame[])
      : [];
  const picked = selectCandidates(all, heldRow, receivedDay, hold.matchedGameId);
  const heldGame = picked.find((g) => (hold.matchedGameId !== null && g.id === hold.matchedGameId) || sameGame(g, heldRow)) ?? picked[0];
  const best = legacy ? (picked.find((g) => easternDateKey(new Date(g.commenceTime)) === receivedDay) ?? heldGame) : heldGame;
  const ordered = [best, ...picked.filter((g) => g !== best)].slice(0, MAX_GAME_CANDIDATES);

  const teamName = heldRow.pickedSide === "HOME" ? heldRow.homeTeam : heldRow.pickedSide === "AWAY" ? heldRow.awayTeam : null;
  const candidates: ReviewGameCandidate[] = ordered.map((g) => ({
    ...g,
    teamSide: teamName ? sideForNickname(g, teamName, sportKey) : null,
    best: g === best,
    homeShort: chipTeamName(g.homeTeam, item.sportName),
    awayShort: chipTeamName(g.awayTeam, item.sportName),
  }));

  const choices: ReviewChoice[] = [];
  for (const c of candidates) {
    const base = { id: gameChoiceId(c.id), label: `${c.awayTeam} @ ${c.homeTeam}`, capperName: heldRow.capperName };
    if (c === candidates.find((x) => x.id === heldGame.id) && sameGame(c, heldRow)) {
      choices.push({ ...base, pick: pickRowToStored(heldRow) });
      continue;
    }
    const r = await resolve(toItem(item), candidateToScoreGame(c));
    choices.push(r.ok ? { ...base, pick: pickRowToStored(r.row) } : { ...base, pick: null, unmatched: r.reason });
  }

  const notes = [
    ...(hold.issue === "spread_sign" && hold.detail ? [hold.detail] : []),
    ...(looksLikeResultPost(item.raw ?? item.description) ? [RESULT_POST_NOTE] : []),
  ];
  const issue =
    hold.issue === "finished" || (legacy && best.status === "final")
      ? "finished"
      : hold.issue === "opponent"
      ? "opponent"
      : hold.issue === "spread_sign"
      ? "spread_sign"
      : "far_future";
  return { choices, game: { issue, notes, receivedAt: receivedAt.toISOString(), item, candidates } };
}
