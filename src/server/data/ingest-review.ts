// The review queue for the unattended Telegram ingest: building the items (each possible answer already matched to
// its game and priced), answering one (resolveReviewItem) and dismissing one (dismissReviewItem). Server-side only,
// no UI yet. Every function takes the userId explicitly and filters by it.
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { cacheKeys } from "@/lib/cache-keys";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";
import { resolveAmbiguousPick } from "@/lib/parse-catalog";
import {
  isReviewOptions,
  pickRowToStored,
  storedToPickRow,
  type ReviewChoice,
  type StoredPick,
  type ReviewOptions,
} from "@/lib/ingest-review-options";
import { createPickRowResolver, type PickRowResolution } from "@/server/data/bulk-import-core";
import { toItem, type CatalogQuestion } from "@/server/data/catalog-import-orchestrator";
import { insertPicksDeduped } from "@/server/data/pick-dedup";
import { fanOutImportedPicks } from "@/server/data/pick-recipients";
import { revalidateCapperRoster } from "@/server/data/capper-roster";
import { revalidateReviewQueue } from "@/server/data/ingest-review-queue";
import { recordCapperNameDecision } from "@/server/data/capper-name-decisions";
import { buildGameChoiceOptions, chipTeamName, itemFromStoredPick, type StoredItem } from "@/server/data/review-game-choices";
import { decideLearnedAlias, isLearnableSport, pickTeamText } from "@/lib/learned-team-alias";
import { recordLearnedTeamAlias } from "@/server/data/learned-team-aliases";
import { getImportFeedTeams } from "@/server/data/import-feed-teams";
import { findFeedTeamHits } from "@/lib/feed-teams";
import { findTeamNicknames, TEAM_NICKNAME_CANONICAL } from "@/lib/parse-catalog";

// An "Other game…" search result: the game with the chip's short team names.
export type ReviewSearchGame = { sportName: string; game: TeamCandidateGame & { homeShort: string; awayShort: string } };
import { candidateToScoreGame, LIVE_SPORTS, searchLeagueGames, RESOLVABLE_SPORT_KEYS, type TeamCandidateGame } from "@/server/data/odds";
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";
import type { TokenDayRule } from "@/lib/ingest-line-outcome";
import { acceptedPickFromRow, acceptedResult, type ApiAcceptedPick } from "@/lib/api-pick-result";
import {
  capperOnlyQuestionOf,
  capperQuestionKey,
  NEW_CAPPER_CHOICE_ID,
  USE_SUGGESTION_CHOICE_ID,
  type CapperGroupChoiceId,
} from "@/lib/review-new-capper-groups";
import type { IngestQuestionType, Prisma } from "@prisma/client";

export type ReviewItemDraft = {
  capperName: string;
  lineText: string;
  questionType: IngestQuestionType;
  options: ReviewOptions;
};

const choiceFrom = (base: Omit<ReviewChoice, "pick" | "unmatched">, r: PickRowResolution): ReviewChoice =>
  r.ok ? { ...base, pick: pickRowToStored(r.row) } : { ...base, pick: null, unmatched: r.reason };

// One draft per held pick. For each possible answer the game is matched and priced now (the same lookup the import
// uses), so resolveReviewItem never has to match again. The reads are the import's own cached feeds: one loader is
// shared by every choice of every question in the batch.
//
// realTimeIngest (the Telegram ingest passes it): matched as the message arrives, so a game already final then is
// never a choice's game - and because the match is stored, approving the item later never re-judges it.
// dayRule (the bot API's ingest passes it): each choice is matched by the bot API's day rule, like its import.
export async function buildReviewDrafts(
  questions: CatalogQuestion[],
  { realTimeIngest = false, dayRule }: { realTimeIngest?: boolean; dayRule?: TokenDayRule } = {}
): Promise<ReviewItemDraft[]> {
  if (questions.length === 0) return [];
  const resolve = createPickRowResolver({ realTimeIngest }, dayRule);
  // The game chips beside a held game: priced from what is cached, no paid alt-line / prop purchase per chip.
  const resolveChip = createPickRowResolver({ paidLookups: false }, dayRule);
  // Every row the loop below resolves, named up front: each sport-day's odds games are read once for all of them.
  resolve.declare(
    questions.flatMap((q) =>
      q.type === "AMBIGUOUS_TEAM" || q.type === "PLAYER_AMBIGUITY"
        ? q.options.map((option) => resolveAmbiguousPick(q.pick, option)).filter((p) => !p.unresolvedReason).map((p) => toItem(p, q.pick.capperName))
        : [toItem(q.pick, q.pick.capperName)]
    )
  );
  const heldAt = Date.now();
  const drafts: ReviewItemDraft[] = [];
  for (const q of questions) {
    const lineText = q.pick.raw;
    const capperName = q.pick.capperName;
    if (q.type === "AMBIGUOUS_TEAM" || q.type === "PLAYER_AMBIGUITY") {
      const choices: ReviewChoice[] = [];
      for (let i = 0; i < q.options.length; i++) {
        const option = q.options[i];
        // Each option is the league the person would choose: the import's league check never second-guesses it.
        const picked = { ...resolveAmbiguousPick(q.pick, option), leagueChosen: true };
        // A near-miss capper name is settled together with the answer: nothing creates a capper from it.
        const cappers = q.capperSuggestion
          ? [
              { id: "use-suggestion", name: q.capperSuggestion, label: ` - as ${q.capperSuggestion}` },
              { id: "new-capper", name: q.pick.capperName, label: ` - as new capper "${q.pick.capperName}"` },
            ]
          : q.newCapper
            ? [{ id: "", name: q.pick.capperName, label: ` - as new capper "${q.pick.capperName}"` }]
            : [{ id: "", name: q.pick.capperName, label: "" }];
        for (const c of cappers) {
          // An answer the line's "1P"/"2P"/"3P" can't belong to has no pick to store: the choice
          // shows why, and answering it inserts nothing (resolveReviewItem's no-pick path).
          const r: PickRowResolution = picked.unresolvedReason
            ? { ok: false, reason: picked.unresolvedReason }
            : await resolve(toItem(picked, c.name));
          choices.push(
            choiceFrom(
              {
                id: c.id ? `opt:${i}|${c.id}` : `opt:${i}`,
                label: option.label + c.label,
                sport: option.sport,
                nickname: option.nickname,
                ...(option.playerName ? { playerName: option.playerName } : {}),
                ...(option.typedName ? { typedName: option.typedName } : {}),
                capperName: c.name,
              },
              r
            )
          );
        }
      }
      drafts.push({ capperName, lineText, questionType: q.type, options: { choices } });
    } else if (q.type === "MISSING_TOTAL_LINE") {
      const r = await resolve(toItem(q.pick, q.pick.capperName, q.inferredLine));
      drafts.push({
        capperName,
        lineText,
        questionType: q.type,
        options: {
          choices: [choiceFrom({ id: "confirm", label: `Use the market line ${q.inferredLine}`, inferredLine: q.inferredLine, lineReason: q.reason }, r)],
        },
      });
    } else if (q.type === "FAR_FUTURE_GAME") {
      // Which game: the held row (already matched and priced by the import) is the best match's chip; the team's other
      // games from the received day on are chips beside it, each priced now (review-game-choices.ts).
      const { overrideDuplicate: _o, confirmFarFuture: _c, ...item } = toItem(q.pick, q.row.capperName);
      const options = await buildGameChoiceOptions({
        item: item as StoredItem,
        heldRow: q.row,
        hold: q.hold ?? { issue: "far_future", nickname: null, matchedGameId: null },
        receivedAt: new Date(heldAt),
        resolve: resolveChip,
      });
      drafts.push({ capperName, lineText, questionType: q.type, options });
    } else if (q.type === "NEW_CAPPER") {
      // An automated import met a capper name that is not saved and close to none: one click creates the capper (the
      // insert's findOrCreateCapper) and logs the pick. Stored as CAPPER_FUZZY with only the "new-capper" choice, so
      // resolveReviewItem records no name-pair decision (there is no suggestion) and nothing new is needed in the schema.
      const r = await resolve(toItem(q.pick, q.rawName));
      drafts.push({
        capperName,
        lineText,
        questionType: "CAPPER_FUZZY",
        options: { choices: [choiceFrom({ id: "new-capper", label: `Create capper "${q.rawName}"`, capperName: q.rawName }, r)] },
      });
    } else {
      // CAPPER_FUZZY: the pick is fully resolved, only the capper is open.
      const r = await resolve(toItem(q.pick, q.rawName));
      drafts.push({
        capperName,
        lineText,
        questionType: q.type,
        options: {
          choices: [
            choiceFrom({ id: "use-suggestion", label: `Use existing capper "${q.suggestion}"`, capperName: q.suggestion }, r),
            choiceFrom({ id: "new-capper", label: `New capper "${q.rawName}"`, capperName: q.rawName }, r),
          ],
        },
      });
    }
  }
  return drafts;
}

export type ReviewResult =
  | { ok: true; pickId: string }
  | { ok: false; error: "not_found" | "not_pending" | "bad_choice" | "no_game_match" | "duplicate" | "limit" | "failed"; message: string };

// Answers one review item: inserts the pick stored on the chosen option (no game matching, no price lookup) through
// the same duplicate-checked, limit-checked insert the importer uses, then marks the item RESOLVED. The item is
// claimed first (PENDING -> RESOLVED, one conditional update), so a double tap inserts once.
export async function resolveReviewItem(userId: string, itemId: string, choiceId: string): Promise<ReviewResult> {
  const item = await prisma.ingestReviewItem.findFirst({
    where: { id: itemId, userId },
    select: { id: true, status: true, options: true, questionType: true, ingestBatchId: true, ingestBatch: { select: { sourceType: true } } },
  });
  if (!item) return { ok: false, error: "not_found", message: "No such review item." };
  if (item.status !== "PENDING") return { ok: false, error: "not_pending", message: "This item was already answered." };
  if (!isReviewOptions(item.options)) return { ok: false, error: "failed", message: "The stored options are unreadable." };
  const choice = item.options.choices.find((c) => c.id === choiceId);
  if (!choice) return { ok: false, error: "bad_choice", message: "That is not one of this item's choices." };
  if (!choice.pick) return { ok: false, error: "no_game_match", message: choice.unmatched ?? "No game was matched for this choice." };

  return insertReviewPick(userId, { ...item, options: item.options }, choice.pick, choice.capperName, choice.id);
}

// One capper answer for every waiting row that asks the same capper question (lib/review-new-capper-groups.ts): a
// brand-new name ("Create capper") or a near-miss name ("Use existing capper" / "New capper"). The items are read in
// one query, each is checked to ask exactly the first one's question, then each pick is logged through the same
// claim + duplicate- and limit-checked insert as a single answer (insertReviewPick), one after another, so a new
// capper is created by the first insert (findOrCreateCapper) and found by the rest. The name-pair answer is recorded
// once. Every pick is filed under the chosen choice's one spelling. A row that is refused (already answered, a
// duplicate, the plan limit) is reported and stays as it was; the others are still logged.
export type CapperBatchResult =
  | { ok: false; message: string }
  | { ok: true; capperName: string; logged: { itemId: string; pickId: string }[]; failed: { itemId: string; message: string }[] };

export const CAPPER_BATCH_MAX = 50;

export async function resolveCapperReviewItems(userId: string, itemIds: readonly string[], choiceId: CapperGroupChoiceId): Promise<CapperBatchResult> {
  if (choiceId !== NEW_CAPPER_CHOICE_ID && choiceId !== USE_SUGGESTION_CHOICE_ID) return { ok: false, message: "That is not one of these picks' choices." };
  const ids = Array.from(new Set(itemIds.filter((id) => typeof id === "string" && id.length > 0))).slice(0, CAPPER_BATCH_MAX);
  if (ids.length === 0) return { ok: false, message: "No picks to log." };
  const items = await prisma.ingestReviewItem.findMany({
    where: { id: { in: ids }, userId },
    select: { id: true, status: true, options: true, questionType: true, ingestBatchId: true, ingestBatch: { select: { sourceType: true } } },
  });
  const byId = new Map(items.map((i) => [i.id, i]));
  let groupKey: string | null = null;
  let capperName = "";
  let decisionRecorded = false;
  const logged: { itemId: string; pickId: string }[] = [];
  const failed: { itemId: string; message: string }[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) {
      failed.push({ itemId: id, message: "No such review item." });
      continue;
    }
    if (item.status !== "PENDING") {
      failed.push({ itemId: id, message: "This item was already answered." });
      continue;
    }
    const options = isReviewOptions(item.options) ? item.options : null;
    const question = options
      ? capperOnlyQuestionOf(
          item.questionType,
          options.choices.map((c) => ({ id: c.id, capperName: c.capperName, playable: !!c.pick }))
        )
      : null;
    const choice = options?.choices.find((c) => c.id === choiceId);
    const chosenName = (choice?.capperName ?? "").trim();
    if (!options || !question || !choice || !choice.pick || !chosenName) {
      failed.push({ itemId: id, message: "This pick asks something else." });
      continue;
    }
    const key = capperQuestionKey(question);
    if (groupKey === null) {
      groupKey = key;
      capperName = chosenName;
    } else if (key !== groupKey) {
      failed.push({ itemId: id, message: "This pick asks about another capper." });
      continue;
    }
    const res = await insertReviewPick(userId, { ...item, options }, choice.pick, capperName, choice.id, { recordNameDecision: !decisionRecorded });
    if (res.ok) {
      decisionRecorded = true;
      logged.push({ itemId: id, pickId: res.pickId });
    } else failed.push({ itemId: id, message: res.message });
  }
  if (groupKey === null) return { ok: false, message: failed[0]?.message ?? "No picks to log." };
  return { ok: true, capperName, logged, failed };
}

type ReviewItemForInsert = {
  id: string;
  questionType: IngestQuestionType;
  options: ReviewOptions;
  ingestBatchId: string;
  ingestBatch: { sourceType: string };
};

// The insert behind every answer (a stored choice, or a game picked through "Other game…"): claims the item, inserts
// the pick through the duplicate- and limit-checked insert, and releases the claim on any refusal.
async function insertReviewPick(
  userId: string,
  item: ReviewItemForInsert,
  pick: StoredPick,
  capperName: string | undefined,
  choiceId: string,
  { recordNameDecision = true }: { recordNameDecision?: boolean } = {}
): Promise<ReviewResult> {
  const itemId = item.id;
  const claimed = await prisma.ingestReviewItem.updateMany({
    where: { id: itemId, userId, status: "PENDING" },
    data: { status: "RESOLVED", resolvedAt: new Date() },
  });
  if (claimed.count === 0) return { ok: false, error: "not_pending", message: "This item was already answered." };

  const release = () =>
    prisma.ingestReviewItem.updateMany({ where: { id: itemId, userId, status: "RESOLVED", resolvedPickId: null }, data: { status: "PENDING", resolvedAt: null } });

  let result: Awaited<ReturnType<typeof insertPicksDeduped>>;
  try {
    result = await insertPicksDeduped(userId, [storedToPickRow(pick, capperName)]);
  } catch (err) {
    await release();
    console.error("[ingest-review] insert failed", itemId, err instanceof Error ? err.message : err);
    return { ok: false, error: "failed", message: "The pick could not be saved." };
  }
  if (!result.allowed) {
    await release();
    return { ok: false, error: "limit", message: result.message };
  }
  if (result.created.length === 0) {
    await release();
    return { ok: false, error: "duplicate", message: "This pick is already logged." };
  }
  const pickId = result.created[0].id;
  // A capper name-pair answer is remembered so the same pair is not asked again. Best effort: the pick is already saved.
  if (item.questionType === "CAPPER_FUZZY" && recordNameDecision) {
    const existing = item.options.choices.find((c) => c.id === "use-suggestion")?.capperName;
    const typed = item.options.choices.find((c) => c.id === "new-capper")?.capperName;
    if (existing && typed) await recordCapperNameDecision(userId, typed, existing, choiceId === "use-suggestion" ? "SAME" : "DIFFERENT").catch(() => undefined);
  }
  // An approved review item is an imported pick: it goes to the active recipients like the rest of the batch did -
  // except a bot API batch's (API_TOKEN), whose picks are never copied to recipients (skipRecipientFanOut).
  if (item.ingestBatch.sourceType !== "API_TOKEN") {
    await fanOutImportedPicks(userId, [{ row: storedToPickRow(pick, capperName), sourcePickId: pickId }]);
  }
  await prisma.ingestReviewItem.updateMany({ where: { id: itemId, userId }, data: { resolvedPickId: pickId } });
  // A bot API pick waiting on this item is now accepted: a resend of its client_id returns this pick.
  if (item.ingestBatch.sourceType === "API_TOKEN") {
    await acceptApiSubmissionForItem(item.ingestBatchId, itemId, acceptedPickFromRow(storedToPickRow(pick, capperName), pickId));
  }
  revalidateTag(cacheKeys.dashboard(userId));
  revalidateLivePulse(userId, [storedToPickRow(pick, capperName).gameTime]);
  if (result.cappersAdded > 0) revalidateCapperRoster(userId);
  revalidateReviewQueue(userId);
  return { ok: true, pickId };
}

// ---- game-choice rows ("Log to" chips, review-game-choices.ts) ----

// "Other game…": games across the received day +-1 (Eastern) whose team names contain the query - the row's own
// league first, then every other supported league (a misread league). Reads the cached feeds only.
export async function searchGamesForReviewItem(userId: string, itemId: string, query: string): Promise<ReviewSearchGame[]> {
  const item = await prisma.ingestReviewItem.findFirst({
    where: { id: itemId, userId, status: "PENDING", questionType: "FAR_FUTURE_GAME" },
    select: { options: true, createdAt: true },
  });
  if (!item || !isReviewOptions(item.options)) return [];
  const q = query.trim().slice(0, 60);
  if (q.length < 2) return [];
  const receivedDay = easternDateKey(item.options.game ? new Date(item.options.game.receivedAt) : item.createdAt);
  const ownSport = item.options.game?.item?.sportName ?? item.options.choices.find((c) => c.pick)?.pick?.sportName;
  const leagues = LIVE_SPORTS.filter((s) => RESOLVABLE_SPORT_KEYS.includes(s.key)).sort(
    (a, b) => Number(b.label === ownSport) - Number(a.label === ownSport)
  );
  const out: ReviewSearchGame[] = [];
  for (const league of leagues) {
    const games = await searchLeagueGames(league.key, q, addDaysToDateKey(receivedDay, -1), addDaysToDateKey(receivedDay, 1)).catch(() => []);
    for (const game of games) {
      out.push({ sportName: league.label, game: { ...game, homeShort: chipTeamName(game.homeTeam, league.label), awayShort: chipTeamName(game.awayTeam, league.label) } });
    }
    if (out.length >= 12) break;
  }
  return out.slice(0, 12);
}

// Logs a held game-choice row's pick on a game found through "Other game…". The game is looked up again here by id
// (never taken from the client), then the pick is priced on it like a chip and inserted like any answer. side: which
// team the pick is on, for a bet that has one (ML / spread / team total); a total or prop leaves it out.
export async function resolveReviewItemOnGame(
  userId: string,
  itemId: string,
  sportName: string,
  gameId: string,
  side: "HOME" | "AWAY" | null
): Promise<ReviewResult & { gameFinal?: boolean }> {
  const item = await prisma.ingestReviewItem.findFirst({
    where: { id: itemId, userId },
    select: { id: true, status: true, options: true, lineText: true, questionType: true, ingestBatchId: true, ingestBatch: { select: { sourceType: true } } },
  });
  if (!item) return { ok: false, error: "not_found", message: "No such review item." };
  if (item.status !== "PENDING") return { ok: false, error: "not_pending", message: "This item was already answered." };
  if (item.questionType !== "FAR_FUTURE_GAME" || !isReviewOptions(item.options)) return { ok: false, error: "bad_choice", message: "This item does not ask for a game." };
  const league = LIVE_SPORTS.find((s) => s.label === sportName && RESOLVABLE_SPORT_KEYS.includes(s.key));
  if (!league) return { ok: false, error: "bad_choice", message: "Unknown league." };
  const stored = item.options.choices.find((c) => c.pick)?.pick ?? null;
  const base: StoredItem | null = item.options.game?.item ?? (stored ? itemFromStoredPick(stored, item.lineText) : null);
  if (!base) return { ok: false, error: "failed", message: "The stored pick is unreadable." };
  const receivedDay = easternDateKey(item.options.game ? new Date(item.options.game.receivedAt) : new Date());
  const games = await searchLeagueGames(league.key, "", addDaysToDateKey(receivedDay, -1), addDaysToDateKey(receivedDay, 1), 500);
  const game = games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: "bad_choice", message: "That game is no longer listed." };

  const teamNicknames = side === "HOME" ? [game.homeTeam] : side === "AWAY" ? [game.awayTeam] : [game.homeTeam, game.awayTeam];
  const resolve = createPickRowResolver();
  const r = await resolve({ ...base, sportName: league.label, teamNicknames, overrideDuplicate: false }, candidateToScoreGame(game));
  if (!r.ok) return { ok: false, error: "no_game_match", message: r.reason };
  const capperName = item.options.choices.find((c) => c.pick)?.capperName ?? base.capperName;
  const res = await insertReviewPick(userId, { ...item, options: item.options }, pickRowToStored(r.row), capperName, "other:" + gameId);
  if (res.ok) await learnAliasFromOtherGame(userId, item.id, item.lineText, league.label, game, side);
  return res.ok ? { ...res, gameFinal: game.status === "final" } : res;
}

// A college pick logged through "Other game…" whose team text named neither team of the chosen game teaches that
// spelling (lib/learned-team-alias.ts decideLearnedAlias), so the next line spelled that way resolves on its own.
// Best effort, after the pick is saved: a failure here never undoes or blocks the answer. Reads only the cached team
// list (and the user's cached aliases) the importer reads.
async function learnAliasFromOtherGame(
  userId: string,
  itemId: string,
  lineText: string,
  sportName: string,
  game: { homeTeam: string; awayTeam: string },
  side: "HOME" | "AWAY" | null
): Promise<void> {
  if (!isLearnableSport(sportName)) return;
  try {
    const text = pickTeamText(lineText);
    if (!text) return;
    const teams = (await getImportFeedTeams(userId)).filter((t) => t.sport === sportName);
    const resolvedTeams = [
      ...findFeedTeamHits(text, teams).map((h) => h.team.name),
      ...findTeamNicknames(text, sportName).map((n) => TEAM_NICKNAME_CANONICAL[n] ?? n),
    ];
    const alias = decideLearnedAlias({ sportName, lineText, game, side, resolvedTeams });
    if (alias) await recordLearnedTeamAlias(userId, alias, itemId);
  } catch (err) {
    console.error("[ingest-review] learning a team alias failed", itemId, err instanceof Error ? err.message : err);
  }
}

// Rows held before 2026-12-02 carry one stored choice ("Yes, this game") and no chips. The queue calls this for them
// the first time it shows them: the chips are built once (legacy: best match = the team's game on the received day)
// and saved, so later renders read them like any other row. Only PENDING FAR_FUTURE_GAME rows of this user, by id.
// Returns the ids it filled in.
export async function ensureGameChoices(userId: string, itemIds: string[]): Promise<string[]> {
  const ids = itemIds.filter((id) => typeof id === "string").slice(0, 50);
  if (ids.length === 0) return [];
  const rows = await prisma.ingestReviewItem.findMany({
    where: { id: { in: ids }, userId, status: "PENDING", questionType: "FAR_FUTURE_GAME" },
    select: { id: true, options: true, lineText: true, createdAt: true },
  });
  const resolveChip = createPickRowResolver({ paidLookups: false });
  // Every row's team, up front: their chips' games come in one batch read per sport-day, not one read each.
  resolveChip.declare(
    rows.flatMap((row) => {
      const stored = isReviewOptions(row.options) && !row.options.game ? row.options.choices.find((c) => c.pick)?.pick : undefined;
      return stored ? [itemFromStoredPick(stored, row.lineText)] : [];
    })
  );
  const filled: string[] = [];
  for (const row of rows) {
    if (!isReviewOptions(row.options) || row.options.game) continue;
    const stored = row.options.choices.find((c) => c.pick)?.pick;
    if (!stored) continue;
    const options = await buildGameChoiceOptions({
      item: itemFromStoredPick(stored, row.lineText),
      heldRow: storedToPickRow(stored),
      hold: { issue: "far_future", nickname: null, matchedGameId: null },
      receivedAt: row.createdAt,
      resolve: resolveChip,
      legacy: true,
    });
    const done = await prisma.ingestReviewItem.updateMany({
      where: { id: row.id, userId, status: "PENDING" },
      data: { options: options as unknown as Prisma.InputJsonValue },
    });
    if (done.count === 1) filled.push(row.id);
  }
  return filled;
}

export async function dismissReviewItem(userId: string, itemId: string): Promise<{ ok: true } | { ok: false; error: "not_found" | "not_pending" }> {
  const done = await prisma.ingestReviewItem.updateMany({
    where: { id: itemId, userId, status: "PENDING" },
    data: { status: "DISMISSED", resolvedAt: new Date() },
  });
  if (done.count === 1) {
    await dismissApiSubmissionForItem(itemId);
    revalidateReviewQueue(userId);
    return { ok: true };
  }
  const exists = await prisma.ingestReviewItem.findFirst({ where: { id: itemId, userId }, select: { id: true } });
  return { ok: false, error: exists ? "not_pending" : "not_found" };
}

// ---- bot API submissions waiting on a review item (API_TOKEN batches) ----
// Found through the item's batch (the (batchId) index) and the item id. Only a NEEDS_REVIEW submission still pointing
// at this item changes: one resent since then points at its new item and is left alone.

async function acceptApiSubmissionForItem(batchId: string, itemId: string, pick: ApiAcceptedPick): Promise<void> {
  const sub = await prisma.apiPickSubmission.findFirst({
    where: { batchId, reviewItemId: itemId, status: "NEEDS_REVIEW" },
    select: { id: true, clientId: true },
  });
  if (!sub) return;
  await prisma.apiPickSubmission.updateMany({
    where: { id: sub.id, status: "NEEDS_REVIEW" },
    data: { status: "ACCEPTED", pickId: pick.pickId, reason: null, result: acceptedResult(sub.clientId, pick) as unknown as Prisma.InputJsonValue },
  });
}

// One statement, run for every dismissal: for a Telegram item's batch it is an index probe that matches nothing.
async function dismissApiSubmissionForItem(itemId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE api_pick_submissions SET status = 'DISMISSED', "updatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE "batchId" = (SELECT "ingestBatchId" FROM ingest_review_items WHERE id = ${itemId})
      AND "reviewItemId" = ${itemId} AND status = 'NEEDS_REVIEW'`;
}

export function reviewDraftsToRows(batchId: string, userId: string, day: string, drafts: ReviewItemDraft[]): Prisma.IngestReviewItemCreateManyInput[] {
  return drafts.map((d) => ({
    ingestBatchId: batchId,
    userId,
    capperName: d.capperName.slice(0, 200),
    lineText: d.lineText.slice(0, 500),
    day,
    questionType: d.questionType,
    options: d.options as unknown as Prisma.InputJsonValue,
  }));
}
