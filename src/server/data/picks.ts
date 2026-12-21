import { prisma } from "@/lib/prisma";
import type { BetType, PickStatus, Period, Prisma } from "@prisma/client";
import { EV_BADGE_SELECT } from "@/lib/ev-badge";
import { findTeamNickname, teamPhraseRegex, normalizeForGrouping } from "@/lib/parse-catalog";
import { teamNamesMatch } from "@/lib/team-name-match";
import { SPORT_LABEL_TO_KEY } from "@/lib/sport-seasons";
import {
  winPctOf,
  ALL_CATEGORY_KEYS,
  LEAGUE_RECORD_LAST_N,
  PICK_CATEGORY_LABELS,
  type CategoryBreakdownItem,
  type LeagueRecordCard,
  type LeagueRecordColumn,
  type PickCategoryKey,
  type PricedColumn,
  chipSetForLeague,
} from "@/server/data/stats";
import {
  queryCapperRecordBundle,
  type CardRequest,
  type CategoryRequest,
  type PropMarketRequest,
  type PropMarketTotalsRow,
} from "@/server/data/picks-by-capper-aggregates";
import { LIVE_SPORTS, RESOLVABLE_SPORT_KEYS } from "@/server/data/odds";
import { clearGradeFailures } from "@/server/data/grading-failures";
import { getCapperRoster } from "@/server/data/capper-roster";
import { getSportIdByNameInsensitive } from "@/server/data/sport-ids";
import { cacheKeys } from "@/lib/cache-keys";
import { boardWindowBounds, cachedUserPickRead, dataCacheBigPickReads, perRequest, reviveDates } from "@/server/data/user-pick-caches";
import { getViewerScope, pickReadTags, pickScopeSql, pickScopeWhere, scopeKeyPart } from "@/server/data/viewer-scope";
import type { GameCardStreak } from "@/lib/game-card-record-line";
import { easternDateRange } from "@/lib/dates";
import { categoryRecordKey, leagueRecordKey, propMarketRecordKey } from "@/lib/record-keys";
import { propMarketOf, propSportFamily, type PropMarketKey } from "@/lib/prop-market-key";
import { nrfiSide, betScope } from "@/lib/bet-line";
import { segmentUnmatchedReason } from "@/lib/pending-pick-reason";
import { firstHalfLabelPrefixForChipSet } from "@/lib/bet-type-filter";
import {
  findMatchingGameResult,
  nicknameOnlyNoMatchReason,
  resolveOutcome,
  resolvePlayerProp,
  isTextSideAmbiguous,
  pickedSideOnScoreRow,
  SIDE_UNMATCHED_ON_SCORE_REASON,
  MAX_GAME_TIME_DRIFT_MS,
} from "@/server/data/grading";
import { FREE_PICK_LIMIT } from "@/lib/entitlements";
import { countPicksForLimit, getEntitlementsForUser } from "@/server/data/subscriptions";
import { insertPicksDeduped } from "@/server/data/pick-dedup";

// Kept for compatibility with the one existing call site's naming
// (picks/page.tsx expects pickCount/pickLimit/atLimit) - `unlimited` covers
// both BASIC and PRO, not just PRO, now that BASIC exists.
export async function getPickPlanStatus(userId: string) {
  const entitlements = await getEntitlementsForUser(userId);
  const unlimited = entitlements.tier !== "FREE";
  // Only the Free plan has a limit to compare against, so only a Free account counts its picks (up to the limit +
  // 1, see countPicksForLimit); an unlimited account has no count to show and none is read.
  const pickCount = unlimited ? null : await countPicksForLimit(prisma, userId);

  return {
    tier: entitlements.tier,
    unlimited,
    pickCount,
    pickLimit: unlimited ? null : FREE_PICK_LIMIT,
    atLimit: pickCount !== null && pickCount >= FREE_PICK_LIMIT,
  };
}

export async function getSportsWithLeagues() {
  return prisma.sport.findMany({
    include: { leagues: true },
    orderBy: { name: "asc" },
  });
}

// Thrown by createPick when the pick is already logged for this capper and
// game and the caller did not pass allowDuplicate.
export class DuplicatePickError extends Error {
  constructor(public readonly existingLabel: string) {
    super('This capper already has "' + existingLabel + '" logged for this game. Nothing was added.');
    this.name = "DuplicatePickError";
  }
}

export async function createPick(
  userId: string,
  data: {
    capperId: string;
    sportId: string;
    leagueId?: string;
    homeTeam: string;
    awayTeam: string;
    betType: BetType;
    betDetail?: string;
    odds: number;
    line?: number | null;
    period?: Period;
    sportsbook?: string;
    units: number;
    gameTime: Date;
    notes?: string;
  },
  // The form's explicit "Add anyway" on a pick the server called a duplicate.
  { allowDuplicate = false }: { allowDuplicate?: boolean } = {}
) {
  const [capper, sport] = await Promise.all([
    prisma.capper.findFirst({ where: { id: data.capperId, userId } }),
    prisma.sport.findUnique({ where: { id: data.sportId }, select: { name: true } }),
  ]);
  if (!capper) {
    throw new Error("Capper not found.");
  }
  if (!sport) {
    throw new Error("Sport not found.");
  }

  // The actual authorization gate - locks this user's Subscription row and
  // checks the Free-plan limit atomically with the insert itself, so two
  // concurrent creates for the same user can't both slip past the check
  // (see insertPicksInTransaction for why a plain count-then-create
  // isn't safe here). Single-pick creation is just the N=1 case of the same
  // batch path bulk import uses.
  // The manual form's price is always the one the user typed.
  //
  // Same server-side duplicate check as the catalog import, in the same
  // transaction as the gate and the insert (see insertPicksDeduped): a pick
  // already logged for this capper and game is refused unless allowDuplicate.
  const result = await insertPicksDeduped(userId, [
    { ...data, oddsSource: "STATED", postedLine: data.line ?? null, oddsCapturedAt: new Date(), capperName: capper.name, sportName: sport.name, overrideDuplicate: allowDuplicate },
  ]);
  if (!result.allowed) {
    throw new Error(result.message);
  }
  if (result.skippedDuplicates.length > 0) {
    throw new DuplicatePickError(result.skippedDuplicates[0].existingLabel);
  }
  return result.created[0];
}

// A manual grade or cancel of an ORIGINAL pick carries to its recipient copies
// (pick-recipients.ts) that are still PENDING: same status, same manual-grade
// fields (fuzzy flag cleared, gradedAt stamped, grade-failure row cleared).
// Copies already graded are never touched (the status: PENDING guard), and the
// grade-picks cron never calls this, so automatic grading stays per copy.
//
// Reads: the source's recipient ids (pick_recipients, indexed on sourceUserId;
// zero rows for a user with no recipients), then that recipient set's PENDING
// copies of this one pick, id + userId only, through the (userId, status) index.
// Returns the recipient user ids whose copies changed, for cache invalidation.
export async function carryManualGradeToCopies(sourceUserId: string, sourcePickId: string, status: PickStatus): Promise<string[]> {
  if (status === "PENDING") return [];
  const recipients = await prisma.pickRecipient.findMany({ where: { sourceUserId }, select: { recipientUserId: true } });
  if (recipients.length === 0) return [];
  const copies = await prisma.pick.findMany({
    where: { userId: { in: recipients.map((r) => r.recipientUserId) }, status: "PENDING", isRecipientCopy: true, sourcePickId },
    select: { id: true, userId: true },
  });
  if (copies.length === 0) return [];
  const ids = copies.map((c) => c.id);
  const { count } = await prisma.pick.updateMany({
    where: { id: { in: ids }, status: "PENDING" },
    data: { status, gradedViaFuzzyMatch: false, gradedAt: new Date() },
  });
  await clearGradeFailures(ids);
  return count > 0 ? [...new Set(copies.map((c) => c.userId))] : [];
}

// Returns the updated pick, the recipient user ids whose copies the grade carried to, and the pick's previous
// status and gameTime (the Picks Pulse busts only on a cancel / un-cancel of a pick on today's slate).
export async function updatePickStatus(userId: string, pickId: string, status: PickStatus) {
  const pick = await prisma.pick.findFirst({ where: { id: pickId, userId } });
  if (!pick) {
    throw new Error("Pick not found.");
  }

  const wasPending = pick.status === "PENDING";

  const updated = await prisma.pick.update({
    where: { id: pickId },
    data: {
      status,
      // A manual grade is the user's authoritative answer: clear the fuzzy-match
      // flag so regradeAllFuzzyMatchedPicks (which re-grades every row still
      // flagged true once an exact GameResult appears) can never overwrite it.
      gradedViaFuzzyMatch: false,
      ...(wasPending && status !== "PENDING" ? { gradedAt: new Date() } : {}),
    },
  });
  // Any status change ends the grading pass's retry backoff for this pick: a
  // manual grade has nothing left to explain, and a pick put back to PENDING
  // gets a fresh start.
  await clearGradeFailures([pickId]);
  // A copy has no copies of its own: only an original carries.
  const copyUserIds = pick.isRecipientCopy ? [] : await carryManualGradeToCopies(userId, pickId, status);
  return { pick: updated, copyUserIds, previousStatus: pick.status, gameTime: pick.gameTime };
}

// Permanently removes one standalone Pick. Scoped by id + userId ONLY (never
// a name or text match - standing project rule after the production
// delete-by-text incident); the single deleteMany is atomic, so a pick that
// isn't this user's simply matches nothing. count === 0 means "not found or
// not yours" - same opaque message either way, so this never confirms
// another user's pick id exists.
export async function deletePick(userId: string, pickId: string): Promise<void> {
  const { count } = await prisma.pick.deleteMany({ where: { id: pickId, userId } });
  if (count === 0) {
    throw new Error("Pick not found.");
  }
}

export type PendingPickRow = {
  id: string;
  capperName: string;
  homeTeam: string;
  awayTeam: string;
  betType: BetType;
  betDetail: string | null;
  line: number | null;
  odds: number;
  units: number;
  gameTime: Date;
  ageHours: number; // now - gameTime; can be negative for a game that hasn't started yet
  unmatchedReason: string | null;
};

// A game with no free score source wired up (see RESOLVABLE_SPORT_KEYS) will
// never auto-grade at all - flag that immediately, it's not worth waiting on.
// For resolvable sports, only flag "no matching game found" once the game
// itself is well past over (6h past its start time) - before that, a null
// match just means the game hasn't finished and posted a final yet, which is
// normal, not a problem.
const UNMATCHED_CHECK_DELAY_HOURS = 6;

export async function getPendingPicksForUser(userId: string): Promise<PendingPickRow[]> {
  const picks = await prisma.pick.findMany({
    where: { userId, status: "PENDING" },
    // Only the names are read (capperName on the row, the sport label for prop resolution).
    include: { capper: { select: { name: true } }, sport: { select: { name: true } } },
    orderBy: { gameTime: "asc" },
  });

  const now = Date.now();

  return Promise.all(
    picks.map(async (p) => {
      const ageHours = (now - p.gameTime.getTime()) / 3600000;
      const sportKey = LIVE_SPORTS.find((s) => s.label === p.sport.name)?.key;
      const resolvable = sportKey ? RESOLVABLE_SPORT_KEYS.includes(sportKey) : false;

      let unmatchedReason: string | null = null;
      if (!resolvable) {
        unmatchedReason = "sport not tracked";
      } else if (ageHours > UNMATCHED_CHECK_DELAY_HOURS) {
        const match = await findMatchingGameResult(sportKey!, p);
        if (!match) {
          unmatchedReason = (await nicknameOnlyNoMatchReason(sportKey!, p)) ?? "no matching game found";
        } else if (p.betType === "PLAYER_PROP") {
          // Player props resolve differently (player-level box-score data,
          // not resolveOutcome/gradePick's team-score path) - reuses the same
          // resolvePlayerProp dispatcher the real grader calls (which routes
          // to resolveTouchdownProp for TD props and resolveYardageOrReceptionsProp
          // for the 4 structured markets), so this reason always reflects the
          // actual reason grading is stuck for THIS pick's market, not a
          // stale TD-specific guess.
          const propResult = await resolvePlayerProp(p, match.game.externalId, p.sport.name);
          if (propResult.outcome === null) {
            unmatchedReason = "matched game, but " + propResult.reason;
          }
        } else if (!resolveOutcome(p, match.game)) {
          // Game matched fine but resolveOutcome couldn't produce WIN/LOSS/
          // PUSH. Spell out which of the three reasons it is so this doesn't
          // always read as the generic "no number" case.
          const scope = p.betType === "NRFI" ? "FULL_GAME" : betScope(p.betDetail, p.sport.name);
          const sportFirstHalfPrefix = firstHalfLabelPrefixForChipSet(chipSetForLeague(p.sport.name));
          const segmentReason = segmentUnmatchedReason(scope, p.period, sportKey, sportFirstHalfPrefix);
          if (segmentReason) {
            unmatchedReason = segmentReason;
          } else if (pickedSideOnScoreRow(p, { ...match.game, sportKey: sportKey ?? undefined }) === "UNMATCHED") {
            unmatchedReason = SIDE_UNMATCHED_ON_SCORE_REASON;
          } else if (isTextSideAmbiguous(p.betType, p.betDetail ?? p.homeTeam, match.game.homeTeam, match.game.awayTeam, p.pickedSide)) {
            unmatchedReason =
              "matched game, but the bet text names both teams and no side was recorded at import, so it can't tell which team was picked - needs manual grading";
          } else {
            unmatchedReason = "matched game, but couldn't parse a gradable number from the bet text";
          }
        }
      }

      return {
        id: p.id,
        capperName: p.capper.name,
        homeTeam: p.homeTeam,
        awayTeam: p.awayTeam,
        betType: p.betType,
        betDetail: p.betDetail,
        line: p.line,
        odds: p.odds,
        units: p.units,
        gameTime: p.gameTime,
        ageHours,
        unmatchedReason,
      };
    })
  );
}

export type PickFilters = {
  capperId?: string;
  sportId?: string;
  status?: PickStatus;
  // Eastern-calendar-day keys ("YYYY-MM-DD"), both inclusive - a single day
  // is startDateKey === endDateKey. Required in practice (the Picks page
  // always resolves a default of "today" before calling this), but optional
  // here so every other caller of this file's PickFilters-shaped filtering
  // isn't forced to thread a date range through for no reason.
  startDateKey?: string;
  endDateKey?: string;
};

// betType/period aren't filtered here anymore - the Picks page's unified bet
// type filter (Spread/F5 Spread/Moneyline/.../NRFI/YRFI) needs betDetail text
// (for the NRFI/YRFI split) that a plain Prisma where-clause can't express, so
// it's applied in-memory after this fetch, the same way favorite/underdog
// filtering already is.
//
// The date range, unlike those two, IS applied here at the query level (on
// `gameTime`, real DB WHERE clause via easternDateRange) rather than fetched-
// then-filtered - this is the actual fix for the Picks page loading its
// entire pick history (2,000+ rows and growing with every sport added) on
// every page load. Every other caller of PickFilters that doesn't pass a
// date range is unaffected (no date clause is added at all), same as before.
// The columns /picks renders, filters and totals on - nothing else. No
// includes: the page already loads the user's capper roster and the sports
// list in the same Promise.all, and joins the names on with
// withCapperAndSportNames below (the league was never read).
export const FILTERED_PICK_SELECT = {
  id: true,
  capperId: true,
  sportId: true,
  homeTeam: true,
  awayTeam: true,
  betType: true,
  betDetail: true,
  odds: true,
  line: true,
  period: true,
  units: true,
  gameTime: true,
  status: true,
  gradedAt: true,
  pickedSide: true,
  propMarket: true,
  // The Unique Picks tile groups props by player (lib/unique-picks.ts); one short string, null off props.
  playerName: true,
  gameNumber: true,
  category: true,
  // The ledger row's "Live entry" chip (Pick.enteredLive): one boolean per row.
  enteredLive: true,
  // The +EV badge (lib/ev-badge.ts): 8 small scalars, null on every pick with no EV.
  ...EV_BADGE_SELECT,
} as const satisfies Prisma.PickSelect;

// Read directly while dataCacheBigPickReads() is off (user-pick-caches.ts: the Data Cache costs more than the
// egress it saves for an entry this size). When on: cached per user + filter set (tag picks:<userId>, 300 s). Every
// filter is in the key, and the dates are Eastern day keys - never a timestamp - so two loads share one entry.
// userId is read only for a private client (viewer-scope.ts), whose ledger shows the source's rows read-only; every
// other user's rows are all their own, so the column is not read for them.
type FilteredPickRow = Prisma.PickGetPayload<{ select: typeof FILTERED_PICK_SELECT }> & { userId?: string };
export const CLIENT_FILTERED_PICK_SELECT = { ...FILTERED_PICK_SELECT, userId: true } as const satisfies Prisma.PickSelect;
export const FILTERED_PICK_DATE_FIELDS = ["gameTime", "gradedAt", "evCheckedAt"] as const satisfies readonly (keyof FilteredPickRow)[];

export function pickFiltersKey(filters: PickFilters): string {
  return [filters.capperId ?? "", filters.sportId ?? "", filters.status ?? "", filters.startDateKey ?? "", filters.endDateKey ?? ""].join("|");
}

// A private client (viewer-scope.ts) gets their own picks plus the source's from their history start; everyone else
// their own, exactly as before. Each row carries userId so the ledger can show the source's rows read-only.
export async function getFilteredPicksForUser(userId: string, filters: PickFilters): Promise<FilteredPickRow[]> {
  if (!dataCacheBigPickReads()) return loadFilteredPicksForUser(userId, filters);
  const scope = await getViewerScope(userId);
  const rows = await cachedUserPickRead(userId, cacheKeys.picksList(userId, pickFiltersKey(filters)) + scopeKeyPart(scope),
    () => loadFilteredPicksForUser(userId, filters),
    pickReadTags(scope)
  );
  return reviveDates(rows, FILTERED_PICK_DATE_FIELDS);
}

export async function loadFilteredPicksForUser(userId: string, filters: PickFilters): Promise<FilteredPickRow[]> {
  const dateRange =
    filters.startDateKey && filters.endDateKey
      ? easternDateRange(filters.startDateKey, filters.endDateKey)
      : undefined;
  const scope = await getViewerScope(userId);

  return prisma.pick.findMany({
    where: {
      AND: [
        pickScopeWhere(scope),
        {
          ...(filters.capperId ? { capperId: filters.capperId } : {}),
          ...(filters.sportId ? { sportId: filters.sportId } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(dateRange ? { gameTime: { gte: dateRange.start, lt: dateRange.end } } : {}),
        },
      ],
    },
    select: scope.shared ? CLIENT_FILTERED_PICK_SELECT : FILTERED_PICK_SELECT,
    orderBy: { gameTime: "desc" },
  });
}

// Puts capper.name and sport.name on each row from lists the caller already
// has. A capper or sport missing from those lists (a pick whose capper is not
// in the user's own roster, which the schema does not rule out) is read by id,
// as the old include did, so every row still gets its real name.
export async function withCapperAndSportNames<T extends { capperId: string; sportId: string }>(
  rows: T[],
  cappers: { id: string; name: string }[],
  sports: { id: string; name: string }[]
): Promise<(T & { capper: { name: string }; sport: { name: string } })[]> {
  const capperName = new Map(cappers.map((c) => [c.id, c.name]));
  const sportName = new Map(sports.map((s) => [s.id, s.name]));
  const missingCappers = Array.from(new Set(rows.map((r) => r.capperId).filter((id) => !capperName.has(id))));
  const missingSports = Array.from(new Set(rows.map((r) => r.sportId).filter((id) => !sportName.has(id))));
  const [extraCappers, extraSports] = await Promise.all([
    missingCappers.length > 0
      ? prisma.capper.findMany({ where: { id: { in: missingCappers } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    missingSports.length > 0
      ? prisma.sport.findMany({ where: { id: { in: missingSports } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  for (const c of extraCappers) capperName.set(c.id, c.name);
  for (const s of extraSports) sportName.set(s.id, s.name);
  return rows.map((r) => {
    const cn = capperName.get(r.capperId);
    const sn = sportName.get(r.sportId);
    // Both are required relations; a miss here means the row vanished mid-request.
    if (cn === undefined || sn === undefined) throw new Error("No capper " + r.capperId + " or sport " + r.sportId + " row for a loaded pick.");
    return { ...r, capper: { name: cn }, sport: { name: sn } };
  });
}

// Shared by getPicksForGame and getPicksForGames - tries a home/away
// team-name match first (reliable for picks resolved to a real schedule game
// - see resolveGameForNickname), then falls back to a nickname text search
// against betDetail/homeTeam/awayTeam for picks with free-text team data
// (manual entries, sports without game resolution yet). Both branches are
// narrowed to MAX_GAME_TIME_DRIFT_MS of the game's own commenceTime - the
// same matchup can recur within the ±2-day candidate window a caller queries
// (an MLB series plays the same two teams several days running), so team
// name alone isn't enough to tell "this specific game" from "the same
// matchup two days ago." Same reasoning as findMatchingGameResult's
// withinDrift, just picks-to-a-game instead of a-pick-to-its-game-result.
// The exact branch of matchPicksToGameByTeams: the pick's stored teams are the
// card's, either orientation. A pick a card matched WITHOUT this (the nickname
// fallback) was matched only because no candidate passed it for that card - so
// its card depends on the other picks read with it (see slipPicksOnGameBoards).
export function pickTeamsMatchCard(pick: { homeTeam: string; awayTeam: string }, game: { homeTeam: string; awayTeam: string }, sportKey: string | undefined): boolean {
  return (
    (teamNamesMatch(pick.homeTeam, game.homeTeam, sportKey) && teamNamesMatch(pick.awayTeam, game.awayTeam, sportKey)) ||
    (teamNamesMatch(pick.homeTeam, game.awayTeam, sportKey) && teamNamesMatch(pick.awayTeam, game.homeTeam, sportKey))
  );
}

function matchPicksToGameByTeams<
  T extends { homeTeam: string; awayTeam: string; betDetail: string | null; gameTime: Date },
>(
  candidates: T[],
  game: { homeTeam: string; awayTeam: string; commenceTime: Date },
  sportName: string
): T[] {
  const withinDrift = (picks: T[]) =>
    picks.filter((p) => Math.abs(p.gameTime.getTime() - game.commenceTime.getTime()) <= MAX_GAME_TIME_DRIFT_MS);

  // teamNamesMatch with the league's alias rows, not ===: a pick's teams are
  // stored as the feed that resolved it spelled them (usually ESPN), the card
  // is Odds-API-spelled. With === a pick on "App State Mountaineers" never
  // reached the "Appalachian State Mountaineers" card - and the nickname
  // fallback below could not save it, since that card's nickname is
  // "appalachian state" and the pick says "app state".
  const sportKey = SPORT_LABEL_TO_KEY[sportName];
  // Either orientation: a pick stores the home/away of the feed that resolved it
  // (ESPN), the card the Odds API's, and the two disagree for neutral-site and some
  // campus games (Auburn/Notre Dame 2026-11-19: pick Auburn-home, card ND-home).
  const exact = withinDrift(candidates.filter((p) => pickTeamsMatchCard(p, game, sportKey)));
  if (exact.length > 0) return exact;

  // Fuzzy fallback for picks whose homeTeam/awayTeam is raw text, or is
  // spelled by a different feed than this board's game (picks resolve against
  // the ESPN score feed, the board is Odds-API-spelled - the two disagree for
  // some teams). Mirrors grading's matchGameResult: BOTH teams' nicknames
  // must appear, not just one. Matching on a single side let a pick latch
  // onto an unrelated game that merely shares one team's name - a Colorado /
  // Georgia Tech pick showed up under "West Georgia @ Kennesaw State" (both
  // contain "georgia") and under "Albany @ Buffalo Bulls" ("buffalo" is a
  // substring of "Buffaloes"). teamPhraseRegex, not includes(), so "buffalo"
  // no longer matches inside "buffaloes". If either side's nickname can't be
  // resolved, the matchup can't be confirmed - skip the fuzzy branch (the
  // exact branch above still applies).
  //
  // Accents, apostrophes and periods are folded out of both the nickname and
  // the pick's text (normalizeForGrouping - the same fold the card's team
  // grouping uses), so "san jose state" finds a pick stored as "San José State
  // Spartans" and "hawaii" finds "Hawai'i Rainbow Warriors". The card's name is
  // tried as written first; a nickname key that itself carries punctuation
  // ("st. louis cardinals") only matches that way.
  const nicknameFor = (team: string) =>
    findTeamNickname(team, sportName) ?? findTeamNickname(normalizeForGrouping(team), sportName);
  const homeNickname = nicknameFor(game.homeTeam);
  const awayNickname = nicknameFor(game.awayTeam);
  if (!homeNickname || !awayNickname) return [];
  const homeRe = teamPhraseRegex(normalizeForGrouping(homeNickname));
  const awayRe = teamPhraseRegex(normalizeForGrouping(awayNickname));

  return withinDrift(
    candidates.filter((p) => {
      const text = normalizeForGrouping((p.betDetail ?? "") + " " + p.homeTeam + " " + p.awayTeam);
      return homeRe.test(text) && awayRe.test(text);
    })
  );
}

// A pick whose stored home/away is the reverse of the card's is handed back with the teams
// swapped and pickedSide / mlFavoredSide mirrored, so every reader that groups by HOME/AWAY
// (classifyPickTeamGroup, ML favourite/underdog) sees the card's own orientation. One mirrored
// copy per pick (WeakMap): a pick matched by several cards must stay ONE object for
// assignPicksToNearestGame's identity maps. Picks already in the card's orientation are
// returned untouched.
const mirroredPicks = new WeakMap<object, object>();
const flipSide = (s: unknown) => (s === "HOME" ? "AWAY" : s === "AWAY" ? "HOME" : s);

export function orientPickToGame<T extends { homeTeam: string; awayTeam: string }>(
  pick: T,
  game: { homeTeam: string; awayTeam: string },
  sportKey: string | undefined
): T {
  if (teamNamesMatch(pick.homeTeam, game.homeTeam, sportKey) && teamNamesMatch(pick.awayTeam, game.awayTeam, sportKey)) return pick;
  if (!(teamNamesMatch(pick.homeTeam, game.awayTeam, sportKey) && teamNamesMatch(pick.awayTeam, game.homeTeam, sportKey))) return pick;
  const cached = mirroredPicks.get(pick);
  if (cached) return cached as T;
  const rec = pick as Record<string, unknown>;
  const mirrored: Record<string, unknown> = { ...rec, homeTeam: pick.awayTeam, awayTeam: pick.homeTeam };
  if ("pickedSide" in rec) mirrored.pickedSide = flipSide(rec.pickedSide);
  if ("mlFavoredSide" in rec) mirrored.mlFavoredSide = flipSide(rec.mlFavoredSide);
  mirroredPicks.set(pick, mirrored);
  return mirrored as T;
}

export function matchPicksToGame<
  T extends { homeTeam: string; awayTeam: string; betDetail: string | null; gameTime: Date },
>(
  candidates: T[],
  game: { homeTeam: string; awayTeam: string; commenceTime: Date },
  sportName: string
): T[] {
  const sportKey = SPORT_LABEL_TO_KEY[sportName];
  return matchPicksToGameByTeams(candidates, game, sportName).map((p) => orientPickToGame(p, game, sportKey));
}

// The columns a board / game-detail pick is read with - only what
// matchPicksToGame, assignPicksToNearestGame, toExpanderPick (pickCategory,
// classifyPickTeamGroup included) and the game page read. pickedSide,
// mlFavoredSide and propMarket are OPTIONAL inputs of pickCategory, so the type
// would not catch them missing - drop one and a pick's category silently
// changes (board-picks-window-parity-acceptance-test.ts pins this).
export const BOARD_PICK_SELECT = {
  id: true,
  capperId: true,
  homeTeam: true,
  awayTeam: true,
  betType: true,
  betDetail: true,
  odds: true,
  oddsSource: true,
  line: true,
  period: true,
  units: true,
  datePosted: true,
  gameTime: true,
  status: true,
  pickedSide: true,
  mlFavoredSide: true,
  propMarket: true,
  gameNumber: true,
  // The +EV badge (lib/ev-badge.ts): 8 small scalars, null on every pick with no EV.
  ...EV_BADGE_SELECT,
} satisfies Prisma.PickSelect;

// The capper is joined on from the cached roster (boardPicksInWindow), not read as a relation:
// Prisma's relation select is a second statement, `FROM cappers WHERE id IN (...)`, with an IN list of
// every capper on the board - a new statement shape per list length, on every board load.
export type BoardPickRow = Prisma.PickGetPayload<{ select: typeof BOARD_PICK_SELECT }> & {
  capper: { name: string; colorTag: string | null; isFavorite: boolean };
};

// The canonical chronological tie-break (comparePicksChronological, the SQL
// aggregates). Without it a card's picks came back in whatever order the plan
// produced; nothing ranks on that order, but the cards render in it.
const BOARD_PICK_ORDER: Prisma.PickOrderByWithRelationInput[] = [{ gameTime: "asc" }, { createdAt: "asc" }, { id: "asc" }];

// The rows that can match any of `commenceTimes`: matchPicksToGame keeps a pick
// only within MAX_GAME_TIME_DRIFT_MS (inclusive) of its game, so anything
// outside [earliest - drift, latest + drift] can never reach a card. This used
// to read +-2 days, which fetched picks no card could use.
//
// Repeat calls within one request (the board and the Parlay slip both reading a league) share one promise.
// While dataCacheBigPickReads() is off (user-pick-caches.ts: cost) the exact window is read directly. When on:
// cached per user (tag picks:<userId>, 300 s), the rows of the window widened to 5-min boundaries
// (boardWindowBounds) so every load of the same board reads the same key, cut back to the exact window here, which
// leaves the result identical to the exact read; Dates are revived from the Data Cache's JSON.
type BoardWindowRawRow = Prisma.PickGetPayload<{ select: typeof BOARD_PICK_SELECT }>;
export const BOARD_WINDOW_DATE_FIELDS = ["datePosted", "gameTime", "evCheckedAt"] as const satisfies readonly (keyof BoardWindowRawRow)[];

export async function loadBoardWindowRows(userId: string, sportId: string, fromMs: number, toMs: number): Promise<BoardWindowRawRow[]> {
  const scope = await getViewerScope(userId);
  return prisma.pick.findMany({
    where: { AND: [pickScopeWhere(scope), { sportId, gameTime: { gte: new Date(fromMs), lte: new Date(toMs) } }] },
    select: BOARD_PICK_SELECT,
    orderBy: BOARD_PICK_ORDER,
  });
}

const readBoardWindowRows = perRequest(async (userId: string, sportId: string, bucketFromMs: number, bucketToMs: number): Promise<BoardWindowRawRow[]> => {
  if (!dataCacheBigPickReads()) return loadBoardWindowRows(userId, sportId, bucketFromMs, bucketToMs);
  const scope = await getViewerScope(userId);
  const rows = await cachedUserPickRead(userId, cacheKeys.boardWindow(userId, sportId, bucketFromMs, bucketToMs) + scopeKeyPart(scope),
    () => loadBoardWindowRows(userId, sportId, bucketFromMs, bucketToMs),
    pickReadTags(scope)
  );
  return reviveDates(rows, BOARD_WINDOW_DATE_FIELDS);
});

async function boardPicksInWindow(userId: string, sportId: string, commenceTimes: number[]): Promise<BoardPickRow[]> {
  const { fromMs, toMs, bucketFromMs, bucketToMs } = boardWindowBounds(commenceTimes, MAX_GAME_TIME_DRIFT_MS);
  // Direct reads take the exact window (no extra rows); cached reads take the 5-min bucket. The cut is a no-op on
  // the former.
  const [readFrom, readTo] = dataCacheBigPickReads() ? [bucketFromMs, bucketToMs] : [fromMs, toMs];
  const rows = (await readBoardWindowRows(userId, sportId, readFrom, readTo)).filter((r) => {
    const t = r.gameTime.getTime();
    return t >= fromMs && t <= toMs;
  });
  if (rows.length === 0) return [];
  const roster = new Map((await getCapperRoster(userId)).map((c) => [c.id, c]));
  // A pick whose capper is not in the user's roster (the schema does not rule it out) is read by id,
  // as the relation select did, so every row still gets its capper.
  const missing = Array.from(new Set(rows.map((r) => r.capperId).filter((id) => !roster.has(id))));
  if (missing.length > 0) {
    for (const c of await prisma.capper.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, colorTag: true, isFavorite: true } })) {
      roster.set(c.id, c);
    }
  }
  return rows.map((r) => {
    const c = roster.get(r.capperId);
    // capperId is a required relation; a miss here means the capper vanished mid-request.
    if (!c) throw new Error("No capper " + r.capperId + " row for a loaded pick.");
    return { ...r, capper: { name: c.name, colorTag: c.colorTag, isFavorite: c.isFavorite } };
  });
}

// Finds this user's logged picks for one specific game.
export async function getPicksForGame(
  userId: string,
  params: { sportName: string; homeTeam: string; awayTeam: string; commenceTime: Date }
) {
  const sportId = await getSportIdByNameInsensitive(params.sportName);
  if (!sportId) return [];

  const candidates = await boardPicksInWindow(userId, sportId, [params.commenceTime.getTime()]);
  if (candidates.length === 0) return [];

  return matchPicksToGame(candidates, params, params.sportName);
}

// Same matching as getPicksForGame, batched across every game on a page in a
// single query instead of one round-trip per game. A list page like /live
// can show a dozen-plus games at once - calling getPicksForGame per game (as
// this used to) fires that many separate sport-lookup + pick queries
// concurrently, which is enough to exhaust the DB connection pool on its
// own. Returns picks in the same order as `games`.
export async function getPicksForGames(
  userId: string,
  sportName: string,
  games: { homeTeam: string; awayTeam: string; commenceTime: Date; gameNumber?: number | null }[],
  // Diagnostics only (run trace): filled with how many rows the window read and how many reached a card.
  stats?: { fetched: number; matched: number }
) {
  if (games.length === 0) return [];

  const sportId = await getSportIdByNameInsensitive(sportName);
  if (!sportId) return games.map(() => []);

  const allPicks = await boardPicksInWindow(
    userId,
    sportId,
    games.map((g) => g.commenceTime.getTime())
  );
  if (stats) stats.fetched = allPicks.length;
  if (allPicks.length === 0) return games.map(() => []);

  const assigned = matchPicksToBoardGames(allPicks, sportName, games);
  if (stats) stats.matched = assigned.reduce((n, g) => n + g.length, 0);
  return assigned;
}

// The board's pick-to-card step, on picks already in hand: each pick goes to the
// ONE card it matches nearest (matchPicksToGame per card, then
// assignPicksToNearestGame). Same order as `games`. Pure. A pick's card depends on
// the other picks passed in ONE way only: a card's nickname fallback runs only when
// no passed pick names the card's teams (matchPicksToGameByTeams). The Parlay slip
// places just its own picks and checks that case itself (slipPicksOnGameBoards).
export function matchPicksToBoardGames<T extends { homeTeam: string; awayTeam: string; betDetail: string | null; gameTime: Date; gameNumber?: number | null }>(
  picks: T[],
  sportName: string,
  games: { homeTeam: string; awayTeam: string; commenceTime: Date; gameNumber?: number | null }[]
): T[][] {
  return assignPicksToNearestGame(matchPicksPerBoardGame(picks, sportName, games), games);
}

// Every card's matches before each pick is narrowed to its nearest card.
export function matchPicksPerBoardGame<T extends { homeTeam: string; awayTeam: string; betDetail: string | null; gameTime: Date }>(
  picks: T[],
  sportName: string,
  games: { homeTeam: string; awayTeam: string; commenceTime: Date }[]
): T[][] {
  // No per-game pre-filter: matchPicksToGame applies each game's own drift
  // window itself (the +-2-day slice that used to sit here was always wider).
  return games.map((game) => matchPicksToGame(picks, game, sportName));
}

// Whether any of the user's picks in this league names this card's teams within
// the drift window - i.e. whether the board's read would have made the card skip
// its nickname fallback. Only the slip asks, and only for a card one of its picks
// reached by nickname alone (rare: a pick whose stored teams are raw text).
// Three short columns over one card's +-6 h, never the whole board window.
export async function cardHasTeamNamedPick(
  userId: string,
  sportName: string,
  game: { homeTeam: string; awayTeam: string; commenceTime: Date }
): Promise<boolean> {
  const sportId = await getSportIdByNameInsensitive(sportName);
  if (!sportId) return false;
  const t = game.commenceTime.getTime();
  const scope = await getViewerScope(userId);
  const rows = await prisma.pick.findMany({
    where: { AND: [pickScopeWhere(scope), { sportId, gameTime: { gte: new Date(t - MAX_GAME_TIME_DRIFT_MS), lte: new Date(t + MAX_GAME_TIME_DRIFT_MS) } }] },
    select: { homeTeam: true, awayTeam: true },
  });
  const sportKey = SPORT_LABEL_TO_KEY[sportName];
  return rows.some((r) => pickTeamsMatchCard(r, game, sportKey));
}

// matchPicksToGame matches each game independently, so a pick can land on
// several cards of the same matchup - two legs of a doubleheader, or two cards
// whose start times are both inside the 6h drift window (2026-10-01: the same
// 16 Phillies/Braves picks showed under a 1:00 PM and a 7:11 PM card). Here each
// pick keeps only the ONE card it belongs to: the nearest by
// |gameTime - commenceTime|, ties (a pick exactly equidistant from two cards)
// going to the earlier card, then the lower index. A pick carrying a
// doubleheader gameNumber first rules out cards whose own gameNumber differs;
// if that rules out every card it falls back to plain nearest rather than
// vanishing. Pure; a pick on only one card is returned untouched, in order.
export function assignPicksToNearestGame<T extends { gameTime: Date; gameNumber?: number | null }>(
  matchedPerGame: T[][],
  games: { commenceTime: Date; gameNumber?: number | null }[]
): T[][] {
  const owner = new Map<T, number>();
  const claimants = new Map<T, number[]>();
  matchedPerGame.forEach((picks, gi) => {
    for (const p of picks) claimants.set(p, [...(claimants.get(p) ?? []), gi]);
  });

  for (const [pick, gis] of claimants) {
    if (gis.length === 1) {
      owner.set(pick, gis[0]);
      continue;
    }
    const sameLeg = gis.filter(
      (gi) => pick.gameNumber == null || games[gi].gameNumber == null || games[gi].gameNumber === pick.gameNumber
    );
    const pool = sameLeg.length > 0 ? sameLeg : gis;
    const dist = (gi: number) => Math.abs(pick.gameTime.getTime() - games[gi].commenceTime.getTime());
    pool.sort(
      (a, b) =>
        dist(a) - dist(b) || games[a].commenceTime.getTime() - games[b].commenceTime.getTime() || a - b
    );
    owner.set(pick, pool[0]);
  }

  return matchedPerGame.map((picks, gi) => picks.filter((p) => owner.get(p) === gi));
}

// A capper's all-time record within one specific pickCategory (favorite/
// underdog moneyline, favorite/underdog spread, over/under, etc - the same
// finer-grained split the Dashboard's "Record by category" breakdown and the
// Cappers-page filter chips already use). Splits by SIDE (which way the
// capper's pick actually leaned), not just raw bet type - "8-2 on underdog
// moneyline picks" needs to know which side of the moneyline they were on.
// Returns null if this capper has no picks in that category.
export async function getCapperCategoryRecord(
  userId: string,
  capperId: string,
  category: PickCategoryKey
): Promise<CategoryBreakdownItem | null> {
  const records = await getCapperCategoryRecords(userId, [{ capperId, category }]);
  return records[categoryRecordKey(capperId, category)] ?? null;
}

// Defined in lib/record-keys.ts (client-safe); re-exported here for every existing import.
export { categoryRecordKey, leagueRecordKey, propMarketRecordKey };

export type CapperLeagueRecords = {
  // keyed by leagueRecordKey(capperId, leagueSport, category)
  records: Record<string, LeagueRecordCard | null>;
  // keyed by capperId - the capper's CURRENT OVERALL streak (every sport,
  // every bet type), the exact same currentStreak() value (via computeStats)
  // that powers the Leaderboard / Favorites flame badge. One entry per capper
  // in the request; { type: "NONE", count: 0 } when they have no decided pick.
  streaks: Record<string, GameCardStreak>;
  // keyed by capperId - the capper's record over their most recent
  // LEAGUE_RECORD_LAST_N graded picks across EVERY category and league,
  // segment (Q1-Q4 / half / period) picks included - the same full per-capper
  // history the streak above is derived from, NOT scoped to any card's
  // category or league. null when the capper has fewer than
  // LEAGUE_RECORD_LAST_N graded picks total; the /live card then omits the
  // "Last 20 Picks" row rather than showing a partial count.
  last20: Record<string, LeagueRecordColumn | null>;
};

function toLeagueRecordColumn(wins: number, losses: number, pushes: number): LeagueRecordColumn {
  return { wins, losses, pushes, winPct: winPctOf(wins, losses), count: wins + losses + pushes };
}

export type CapperRecordBundleRequest = {
  // Every pick on a card (or set of cards) - see getCapperLeagueRecords. A
  // null-category entry still puts its capper in the streak/last20 maps but
  // requests no card.
  leagueEntries: { capperId: string; leagueSport: string; category: PickCategoryKey | null }[];
  // Every (capper, category) pair getCapperCategoryRecords needs a record for.
  categoryPairs: { capperId: string; category: PickCategoryKey }[];
  // Every (capper, league, prop market) a per-market prop record is wanted for
  // (getCapperPropMarketRecords). Absent or [] for every caller that doesn't.
  propMarketEntries?: PropMarketEntry[];
  // Per-market prop records count only games before this (default: now).
  asOf?: Date;
  // Also return each card's and prop record's priced picks (LeagueRecordCard.priced), for the Parlay Generator's
  // scoring. Off by default: every other caller's statement and result stay exactly as they were.
  includePricing?: boolean;
};

export type PropMarketEntry = { capperId: string; leagueSport: string; propMarketKey: PropMarketKey };

// A capper's record on one prop market: in `leagueSport` alone, and all-time
// across every league of the market's sport family (prop-market-key.ts).
export type PropMarketRecord = { key: PropMarketKey; league: LeagueRecordColumn; allTime: LeagueRecordColumn; priced?: { league: PricedColumn; allTime: PricedColumn } };

export type CapperRecordBundle = {
  leagueRecords: CapperLeagueRecords;
  categoryRecords: Record<string, CategoryBreakdownItem | null>;
  // keyed by propMarketRecordKey(capperId, leagueSport, key); null when the
  // capper has no decided pick on the market anywhere in its family.
  propMarketRecords: Record<string, PropMarketRecord | null>;
};

const EMPTY_BUNDLE: CapperRecordBundle = { leagueRecords: { records: {}, streaks: {}, last20: {} }, categoryRecords: {}, propMarketRecords: {} };

function addPriced(to: PricedColumn, r: PropMarketTotalsRow): void {
  to.wins += r.pW ?? 0;
  to.losses += r.pL ?? 0;
  to.impliedSum += r.imp ?? 0;
}

// The per-market records for `entries` from propRec's raw (capper, sport,
// propMarket) totals: in-league is the entry's own sport's row, all-time the sum
// of the rows whose sport is in the key's family. Pure - shared with the
// generator replay harness, which builds the same totals from its own rows.
export function propMarketRecordsFromTotals(entries: PropMarketEntry[], rows: PropMarketTotalsRow[]): Record<string, PropMarketRecord | null> {
  const out: Record<string, PropMarketRecord | null> = {};
  for (const e of entries) {
    const family = e.propMarketKey.slice(0, e.propMarketKey.indexOf(":"));
    const market = propMarketOf(e.propMarketKey);
    const all = [0, 0, 0];
    const lg = [0, 0, 0];
    const allPriced: PricedColumn = { wins: 0, losses: 0, impliedSum: 0 };
    const lgPriced: PricedColumn = { wins: 0, losses: 0, impliedSum: 0 };
    let hasPricing = false;
    for (const r of rows) {
      if (r.cid !== e.capperId || r.mkt !== market || propSportFamily(r.sport) !== family) continue;
      all[0] += r.wins;
      all[1] += r.losses;
      all[2] += r.pushes;
      if (r.imp !== undefined) hasPricing = true;
      addPriced(allPriced, r);
      if (r.sport.toUpperCase() === e.leagueSport.toUpperCase()) {
        lg[0] += r.wins;
        lg[1] += r.losses;
        lg[2] += r.pushes;
        addPriced(lgPriced, r);
      }
    }
    const allTime = toLeagueRecordColumn(all[0], all[1], all[2]);
    out[propMarketRecordKey(e.capperId, e.leagueSport, e.propMarketKey)] =
      allTime.count > 0 ? { key: e.propMarketKey, league: toLeagueRecordColumn(lg[0], lg[1], lg[2]), allTime, ...(hasPricing ? { priced: { league: lgPriced, allTime: allPriced } } : {}) } : null;
  }
  return out;
}

// The one query behind getCapperLeagueRecords / getCapperCategoryRecords (see
// docs/design/picks-by-capper-egress.md) - a single database round trip (via
// queryCapperRecordBundle) scans every requested capper's decided picks ONCE
// and returns only the small aggregated result, instead of fetching each
// capper's entire pick history into the app to summarize in JS (the old
// fetchPicksByCapper path, kept only as picks-by-capper-legacy.ts's parity
// reference). Both card requests and category-pair requests can be sent in
// one call (parlay-pool-generator's Hedge/Contrarian build does exactly this,
// collapsing 2 of its 3 sequential calls into 1 - design doc §6); a caller
// that only needs one shape passes [] for the other.
//
// winPct / label / the "count > 0 -> card, else null" collapse are applied
// here in JS with the SAME shared functions the old path used (winPctOf,
// PICK_CATEGORY_LABELS), so there is one implementation of each rule - the
// SQL layer (picks-by-capper-aggregates.ts) returns only raw win/loss/push
// totals.
export async function getCapperRecordBundle(userId: string, req: CapperRecordBundleRequest): Promise<CapperRecordBundle> {
  // streaks/last20 are keyed by leagueEntries' cappers only (matching the old
  // getCapperLeagueRecords, which never saw categoryPairs-only cappers) - a
  // categoryPairs-only capper still gets scanned (it's in the SQL `ids` set
  // below) but never appears in the exposed streaks/last20 maps.
  const leagueCapperIds = Array.from(new Set(req.leagueEntries.map((e) => e.capperId)));
  const propEntries = req.propMarketEntries ?? [];
  const capperIds = Array.from(
    new Set([...leagueCapperIds, ...req.categoryPairs.map((p) => p.capperId), ...propEntries.map((e) => e.capperId)])
  );
  if (capperIds.length === 0) return EMPTY_BUNDLE;

  // Output keys: every non-null-category leagueEntries triple / every
  // categoryPairs pair, deduped - matching the old wrapper, which always set
  // records[key] / categoryRecords[key] (falling back to null) for every
  // entry it was given, INCLUDING a category outside ALL_CATEGORY_KEYS (the
  // old computeLeagueRecordCards/computeCategoryBreakdown simply never
  // produced a card for it, so the final `?? null` fallback still ran - it
  // did not drop the key). A null-category leagueEntries item gets no output
  // key at all, same as before (it only contributes its capperId to the
  // streak/last20 maps).
  const cardOutputKeys = new Map<string, { capperId: string; leagueSport: string; category: PickCategoryKey }>();
  for (const e of req.leagueEntries) {
    if (e.category === null) continue;
    cardOutputKeys.set(leagueRecordKey(e.capperId, e.leagueSport, e.category), {
      capperId: e.capperId,
      leagueSport: e.leagueSport,
      category: e.category,
    });
  }
  const catOutputKeys = new Map<string, { capperId: string; category: PickCategoryKey }>();
  for (const p of req.categoryPairs) {
    catOutputKeys.set(categoryRecordKey(p.capperId, p.category), { capperId: p.capperId, category: p.category });
  }

  // SQL request: the same triples/pairs, restricted to real categories
  // (ALL_CATEGORY_KEYS) - an unrecognized category can never have a card
  // (nothing is ever stamped with it), so it's resolved to null in JS below
  // without a wasted SQL round trip, exactly like the old `order` filter did.
  const allCategoryKeySet = new Set<string>(ALL_CATEGORY_KEYS);
  const cardReq: CardRequest[] = Array.from(cardOutputKeys.values())
    .filter((c) => allCategoryKeySet.has(c.category))
    .map((c) => ({ capperId: c.capperId, leagueSport: c.leagueSport, category: c.category }));
  const catReq: CategoryRequest[] = Array.from(catOutputKeys.values())
    .filter((c) => allCategoryKeySet.has(c.category))
    .map((c) => ({ capperId: c.capperId, category: c.category }));
  // One (capper, propMarket) pair per market, whatever the entry's league: the
  // SQL returns every sport's row, and the family is applied in JS.
  const propReqByKey = new Map<string, PropMarketRequest>();
  for (const e of propEntries) {
    const propMarket = propMarketOf(e.propMarketKey);
    propReqByKey.set(e.capperId + "|" + propMarket, { capperId: e.capperId, propMarket });
  }

  const scope = await getViewerScope(userId);
  const sql = await queryCapperRecordBundle({
    userId,
    ...(scope.shared ? { ownerSql: pickScopeSql(scope) } : {}),
    capperIds,
    cardReq,
    catReq,
    propReq: Array.from(propReqByKey.values()),
    asOf: req.asOf ?? new Date(),
    last20Window: LEAGUE_RECORD_LAST_N,
    ...(req.includePricing ? { includePricing: true } : {}),
  });

  // Cards -> LeagueRecordCard | null, keyed leagueRecordKey (matches the
  // caller-facing `records` map). A card exists iff the overall count > 0
  // (design doc §4.2); the SQL LEFT JOIN always returns a zero row for a
  // requested triple with no decided picks, so a missing row here only ever
  // means "category outside ALL_CATEGORY_KEYS, never sent to SQL".
  const cardRowByKey = new Map(sql.cards.map((c) => [leagueRecordKey(c.cid, c.sport, c.cat as PickCategoryKey), c]));
  const records: Record<string, LeagueRecordCard | null> = {};
  for (const [key, { category }] of cardOutputKeys) {
    const row = cardRowByKey.get(key);
    const overall = toLeagueRecordColumn(row?.oWins ?? 0, row?.oLosses ?? 0, row?.oPushes ?? 0);
    records[key] =
      overall.count > 0
        ? {
            category,
            label: PICK_CATEGORY_LABELS[category],
            overall,
            league: toLeagueRecordColumn(row?.lWins ?? 0, row?.lLosses ?? 0, row?.lPushes ?? 0),
            ...(req.includePricing
              ? {
                  priced: {
                    overall: { wins: row?.oPW ?? 0, losses: row?.oPL ?? 0, impliedSum: row?.oImp ?? 0 },
                    league: { wins: row?.lPW ?? 0, losses: row?.lPL ?? 0, impliedSum: row?.lImp ?? 0 },
                  },
                }
              : {}),
          }
        : null;
  }

  // Category records -> CategoryBreakdownItem | null, keyed categoryRecordKey.
  // item.recent is NOT populated (design doc Q3 - removed; nothing reads it,
  // confirmed by a full grep of src/ for a production reader before this
  // change shipped). `recent` stays undefined, matching CategoryBreakdownItem's
  // own type (optional, present only when a caller asks computeCategoryBreakdown
  // for it - this bundle never does).
  const catRowByKey = new Map(sql.catrec.map((c) => [categoryRecordKey(c.cid, c.cat as PickCategoryKey), c]));
  const categoryRecords: Record<string, CategoryBreakdownItem | null> = {};
  for (const [key, { category }] of catOutputKeys) {
    const row = catRowByKey.get(key);
    const wins = row?.wins ?? 0;
    const losses = row?.losses ?? 0;
    const pushes = row?.pushes ?? 0;
    const count = wins + losses + pushes;
    categoryRecords[key] =
      count > 0
        ? { key: category, label: PICK_CATEGORY_LABELS[category], wins, losses, pushes, winPct: winPctOf(wins, losses), count }
        : null;
  }

  // Streaks / last20, restricted to leagueEntries' cappers (see the comment
  // above capperIds).
  const streakRowByCid = new Map(sql.streaks.map((s) => [s.cid, s]));
  const last20RowByCid = new Map(sql.last20.map((l) => [l.cid, l]));
  const streaks: Record<string, GameCardStreak> = {};
  const last20: Record<string, LeagueRecordColumn | null> = {};
  for (const capperId of leagueCapperIds) {
    const s = streakRowByCid.get(capperId);
    streaks[capperId] = s ? { type: s.type, count: s.count } : { type: "NONE", count: 0 };

    const l = last20RowByCid.get(capperId);
    last20[capperId] = l && l.decided >= LEAGUE_RECORD_LAST_N ? toLeagueRecordColumn(l.wins, l.losses, l.pushes) : null;
  }

  return {
    leagueRecords: { records, streaks, last20 },
    categoryRecords,
    propMarketRecords: propMarketRecordsFromTotals(propEntries, sql.propRec),
  };
}

// A capper's record on one player-prop market, in-league and all-time (that
// market's sport family - prop-market-key.ts), for many (capper, league, market)
// entries at once. The per-market split of what the category records blend into
// TD_PROP "Player Props"; that category is untouched and every record surface
// still shows it. Same one bundle statement as every other record read here -
// a caller that also needs cards or category records should send everything in
// one getCapperRecordBundle call instead. `asOf` keeps games from it on out of
// the counts (default now).
export async function getCapperPropMarketRecords(
  userId: string,
  entries: PropMarketEntry[],
  opts: { asOf?: Date } = {}
): Promise<Record<string, PropMarketRecord | null>> {
  const { propMarketRecords } = await getCapperRecordBundle(userId, { leagueEntries: [], categoryPairs: [], propMarketEntries: entries, asOf: opts.asOf });
  return propMarketRecords;
}

// Batched form of getCapperCategoryRecord for callers that need many
// (capper, category) records at once - the Sharp Money board and the /live
// game-card expander. Thin wrapper over getCapperRecordBundle (Q6).
//
// ALL_CATEGORY_KEYS, not a sport-scoped set - each pair's `category` is
// whatever that pick's own category is (F5 ML, 1st Half ML, NRFI...),
// independent of any sport the caller is looking at. Safe to query every
// sport's picks together since pickCategory splits F5_ML (MLB) from
// FIRST_HALF_ML.
export async function getCapperCategoryRecords(
  userId: string,
  pairs: { capperId: string; category: PickCategoryKey }[]
): Promise<Record<string, CategoryBreakdownItem | null>> {
  const { categoryRecords } = await getCapperRecordBundle(userId, { leagueEntries: [], categoryPairs: pairs });
  return categoryRecords;
}

// The game-card record block's data: per (capper, category) the Overall /
// League columns, plus two capper-wide values keyed by capperId alone - the
// current overall streak for the trailing 🔥/🧊 indicator, and `last20`, the
// record over the capper's most recent LEAGUE_RECORD_LAST_N graded picks
// across every category and league. `leagueSport` is the game's sport (the
// /live page has one per tab). Thin wrapper over getCapperRecordBundle (Q6).
//
// `entries` is every pick on the card. A null-category entry still puts its
// capper in the streak map (the indicator shows on every pick card) but gets
// no record card. records is null for a (capper, category) the capper has
// never had a pick in.
export async function getCapperLeagueRecords(
  userId: string,
  entries: { capperId: string; leagueSport: string; category: PickCategoryKey | null }[]
): Promise<CapperLeagueRecords> {
  const { leagueRecords } = await getCapperRecordBundle(userId, { leagueEntries: entries, categoryPairs: [] });
  return leagueRecords;
}
