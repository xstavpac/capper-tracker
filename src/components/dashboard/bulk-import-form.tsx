"use client";

import { leagueLabel } from "@/lib/league-label";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  parseCatalog,
  resolveAmbiguousPick,
  isPlayerAmbiguityKey,
  type AmbiguousOption,
  type ParsedPick,
} from "@/lib/parse-catalog";
import { asLeagueQuestion, leagueSignalsOf } from "@/lib/league-counterpart";
import { autoResolveAmbiguousPicks } from "@/lib/resolve-ambiguous-catalog";
import { importRowCapError } from "@/lib/import-limits";
import type { ImportAmbiguityEntry } from "@/lib/import-health";
import {
  bulkImportPicksAction,
  bulkImportParlaysAction,
  bulkImportMlpsAction,
  previewBulkImportMatches,
  checkDuplicatePicksAction,
  previewMissingTotalLines,
  type MissingTotalLineResult,
  type PreviewMatchedGame,
  type BulkImportParlayLegItem,
  type BulkImportParlayItem,
  type MlpImportItem,
} from "@/server/actions/bulk-picks";
import { logParseSkippedLinesAction } from "@/server/actions/import-skipped-lines";
import { recoverUnresolvedPicksAction } from "@/server/actions/recover-unresolved-picks";
import { getNflRosterFullNamesAction } from "@/server/actions/get-nfl-roster-names";
import { getImportFeedTeamsAction } from "@/server/actions/get-import-feed-teams";
import { LightningIcon } from "@/components/dashboard/drop-catalog-button";
import { CommonFormatsCard } from "@/components/import/supported-formats";
import { resolveCapperNameSuggestion, type StoredCapperNameDecision } from "@/lib/fuzzy-match";
import { recordCapperNameDecisionAction } from "@/server/actions/capper-name-decisions";
import { ScreenshotDrop } from "@/components/import/screenshot-drop";
import { parkScreenshotQuestionsAction } from "@/server/actions/screenshot-import";
import { SCREENSHOT_DAILY_CAP, addBlocksToText } from "@/lib/screenshot-import";
import { openQuestionFor, type OpenQuestionKind, type ScreenshotQuestion } from "@/lib/screenshot-review";
import {
  isSkippedAsDuplicate,
  importButtonLabel,
  duplicateCheckStatus,
  duplicateCheckBlocksImport,
  resolveCapperName,
  withTimeout,
  DUPLICATE_CHECK_FAILED_MESSAGE,
  DUPLICATE_CHECK_TIMEOUT_MS,
} from "@/lib/duplicate-pick-detection";
import {
  isPendingOrRejectedTotalLine as isPendingOrRejectedTotalLineShared,
  partitionReviewEntries,
  totalSkipped,
  pendingSkipCounts,
  importActionLabel,
  type ReviewPickState,
  describeUnresolvedLines,
  unresolvedReasonBreakdown,
  splitByCapper,
} from "@/lib/bulk-import-summary";
import { betTypeLabel } from "@/lib/bet-line";
import {
  effectiveSlipChoice,
  matchSlipLegs,
  slipParlaySupport,
  mlpSupport,
  mlpDisplayOdds,
  slipTotalOdds,
  SLIP_HELD_NOTE,
  type ParsedSlip,
  type SlipChoice,
} from "@/lib/slip-import";
import { isFarFutureGame, farFutureWarning } from "@/lib/far-future-game";
import { LiveEntryChip } from "@/components/picks/live-entry-chip";
import { capperInitials, formatOdds } from "@/lib/pick-display";
import {
  CapperFuzzyPrompt,
  ChoiceButton,
  ChoiceRow,
  QuestionItem,
  TotalLineExplainer,
  ambiguousKindText,
  ambiguousReasonText,
  promptButtonClass,
  promptLinkClass,
  questionGroupTitleClass,
} from "@/components/import/review-question-ui";

// Sentinel stored in capperFuzzyChoices when the user explicitly confirms a
// name really is a new capper, not a typo of an existing one - distinct from
// "not yet decided" (absent from the map), which is what keeps the
// suggestion prompt showing.
const CONFIRMED_NEW = "__new__";

export function BulkImportForm({
  existingCapperNames,
  nameDecisions = [],
  screenshotReadsLeft = SCREENSHOT_DAILY_CAP,
}: {
  existingCapperNames: string[];
  nameDecisions?: StoredCapperNameDecision[];
  screenshotReadsLeft?: number;
}) {
  // Two ways in, each with its own editable text: typed / pasted, or read from screenshots.
  const [mode, setMode] = useState<InputMode>("paste");
  const [pastedText, setPastedText] = useState("");
  const [shotText, setShotText] = useState("");
  const text = mode === "paste" ? pastedText : shotText;
  const setText = mode === "paste" ? setPastedText : setShotText;
  const [readingShots, setReadingShots] = useState(false);
  const [shotClearSignal, setShotClearSignal] = useState(0);
  // Names one preview's trip to Needs review, so sending it twice adds nothing twice.
  const reviewRequestRef = useRef("");
  const [parsed, setParsed] = useState<ParsedPick[] | null>(null);
  // Multi-leg bet slips (lib/slip-import.ts) and the user's Parlay / Singles choice per slip (keyed by slip key). A
  // capper's MLP (lib/mlp.ts) is a slip too (slip.mlp): always ONE pick, no choice.
  const [slips, setSlips] = useState<ParsedSlip[]>([]);
  const [slipChoices, setSlipChoices] = useState<Record<string, SlipChoice>>({});
  // Lines that looked pick-shaped but couldn't be resolved to any sport/team/
  // player (see parseCatalog's `unresolved` return value) - shown so the user
  // can add them manually instead of them either vanishing or, worse, being
  // silently misread as a capper name that then swallows every real pick
  // after it.
  const [unresolvedLines, setUnresolvedLines] = useState<string[]>([]);
  // Raw lines of picks / parlays with no capper header above them - held
  // back from the import until the user adds a capper (see splitByCapper).
  const [noCapperLines, setNoCapperLines] = useState<string[]>([]);
  // Specific per-line failure reasons from the server recovery pass (line text -> reason).
  const [unresolvedReasons, setUnresolvedReasons] = useState<Record<string, string>>({});
  // Indices in `parsed` for picks the static parser couldn't place and the
  // server's live-schedule fallback recovered (see recoverUnresolvedPicksAction).
  // Shown with a "live schedule" tag so the user can eyeball them - these
  // matched a team playing right now, not the curated lists.
  const [recoveredIndices, setRecoveredIndices] = useState<Set<number>>(new Set());
  const [enrichedOdds, setEnrichedOdds] = useState<Record<number, number>>({});
  // The game each row resolved to, from the same preview call as enrichedOdds
  // (same idx keying) - drives the "Away @ Home - time" sub-line. Absent when a
  // row has the capper's own odds (never resolved in preview) or no game matched.
  const [matchedGames, setMatchedGames] = useState<Record<number, PreviewMatchedGame>>({});
  const [loadingOdds, setLoadingOdds] = useState(false);
  const [importing, setImporting] = useState(false);
  // A whole-import refusal (over the per-import row cap) - distinct from `result`,
  // which reports a run that went through. Nothing was written when this is set.
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    // Raw server-reported skip count (items submitted that bounced) - kept
    // as its own field since it's also what unmatchedGames/errors describe.
    // The toast headline uses `totalSkipped` instead (see below), which
    // folds this in along with every pre-submit skip category.
    skipped: number;
    // The unified count shown in the toast headline - see
    // lib/bulk-import-summary.ts. Sum of every category below plus `skipped`.
    totalSkipped: number;
    errors: string[];
    unmatchedGames: string[];
    // A confirmed doubleheader (MLB's own feed) whose every leg was already
    // final when this pick was resolved - the earliest-not-final default had
    // nothing left to fall back to. Shown with its own message, never lumped
    // into unmatchedGames's "couldn't match to today's schedule" wording,
    // which would wrongly imply the schedule lookup itself failed.
    doubleheaderBothFinal: string[];
    // Picks left out because they matched an existing/earlier pick and the
    // user either chose "Skip" or never answered the prompt (the default is
    // to skip - see isPendingOrSkippedDuplicate). Captured client-side before
    // the preview is cleared so the outcome names them, the same way
    // unmatchedGames does for schedule misses.
    skippedDuplicates: string[];
    // Picks the SERVER refused as duplicates (see insertPicksDeduped) that the
    // preview had not flagged - already logged by the time the import ran.
    serverDuplicates: string[];
    // Lines the client parser never turned into a pick at all - captured
    // client-side the same way skippedDuplicates is, since the pre-submit
    // "couldn't be identified" section disappears once `parsed` is cleared.
    skippedUnresolvedLines: string[];
    // Picks / parlays held back for having no capper header above them.
    skippedNoCapper: string[];
    // Ambiguous-team picks still awaiting a manual choice ("Cardinals?")
    // at the moment Import was clicked.
    skippedAmbiguous: string[];
    // TOTAL picks whose market-line suggestion was left unconfirmed or
    // explicitly rejected at submit time.
    skippedTotalLinePending: string[];
    // Picks matched to a game days away whose warning was left unanswered or answered Skip (never sent).
    skippedFarFuture: string[];
    // Picks the server held for a game days away that the preview had not flagged (BulkImportResult.farFutureHeld).
    farFutureHeld: string[];
    // Picks the server held because the line did not settle which league's game it is on (BulkImportResult.leagueHeld).
    leagueHeld: string[];
    // Picks saved against a game already in progress (BulkImportResult.enteredLive) - the "Live entry" list.
    enteredLive: string[];
    pickLimitBlocked?: { message: string; remaining: number };
    parlaysImported: number;
    // MLPs (lib/mlp.ts): saved as one pick each, not saved because a leg matched no game, and errors.
    mlpsImported: number;
    unmatchedMlps: string[];
    unmatchedParlays: string[];
    // Parlays held because a leg was not read or answered (none of their legs imported, not even as singles).
    heldSlips: string[];
    parlayErrors: string[];
    // Screenshot imports only: unanswered picks now waiting in Needs review, and whether sending them failed.
    sentToReview: string[];
    reviewFailed: boolean;
  } | null>(null);
  // Keyed by the raw capper name as it appears in the pasted text - value is
  // either an existing capper's name (user confirmed "yes, same as") or
  // CONFIRMED_NEW (user confirmed "no, genuinely new"). Absent = not yet
  // decided, which is what keeps the "Did you mean X?" prompt showing.
  const [capperFuzzyChoices, setCapperFuzzyChoices] = useState<Record<string, string>>({});
  // Same-import memory for ambiguous team names (STEP 4 of the disambiguation
  // hierarchy) - keyed by AMBIGUOUS_NICKNAMES key (e.g. "cardinals"), set by
  // either an automatic decision (season/schedule/pick context) or a manual
  // answer. Persists across re-parses within this session (not reset in
  // handleParse) so editing the text and re-pasting still honors an answer
  // already established earlier in the same import.
  const [ambiguousChoices, setAmbiguousChoices] = useState<Record<string, AmbiguousOption>>({});
  // How each ambiguous name in the current paste was settled (the hierarchy's
  // method, or "user"), sent with the import for the ops console's Imports
  // tab only. Reset on every parse.
  const [ambiguityLog, setAmbiguityLog] = useState<ImportAmbiguityEntry[]>([]);
  const [resolving, setResolving] = useState(false);
  // Keyed by index in `parsed`, same indirection as enrichedOdds. Presence
  // means this pick matches an existing logged pick (same capper + game +
  // bet type/side) - absent from duplicateChoices means "not yet decided",
  // which excludes it from the import by default until the user picks
  // "Skip" (confirms exclusion) or "Import anyway".
  const [duplicateFlags, setDuplicateFlags] = useState<Record<number, { message: string }>>({});
  const [duplicateChoices, setDuplicateChoices] = useState<Record<number, "import" | "skip">>({});
  // The duplicate check is a preview, but Import waits for it: how many checks
  // are still running for the current parse, and whether one of them errored or
  // timed out. Either one blocks the import (see duplicateCheckBlocksImport).
  const [dupChecksPending, setDupChecksPending] = useState(0);
  const [dupCheckFailed, setDupCheckFailed] = useState(false);
  // Same idx-keyed indirection as duplicateFlags/duplicateChoices - presence
  // in totalLineFlags means this TOTAL pick's own text had no parseable
  // number and a real market line was found to propose instead. Absent from
  // totalLineChoices means "not yet decided", which excludes it from import
  // by default until the user picks "Use X" or "Skip this pick" - same
  // default-excluded-until-confirmed shape as duplicates, so nothing with an
  // auto-filled number ever imports silently.
  const [totalLineFlags, setTotalLineFlags] = useState<Record<number, MissingTotalLineResult>>({});
  const [totalLineChoices, setTotalLineChoices] = useState<Record<number, "confirm" | "reject">>({});
  // Answers to the far-future warning (lib/far-future-game.ts), keyed like totalLineChoices. Absent = not answered,
  // which keeps the pick out of the import, the same default as a flagged duplicate.
  const [farFutureChoices, setFarFutureChoices] = useState<Record<number, "import" | "skip">>({});

  // Scrolls to the bottom action area (the "Needs your answer" panel and the
  // Import button) right after a fresh Drop Catalog parse - with a large
  // paste that is a long way below the fold, and it is the only place the
  // user has anything left to do. Keyed on its own counter rather than on
  // `parsed` itself, since `parsed` also updates later from unrelated
  // interactions (resolving an ambiguous team, confirming a fuzzy capper
  // match) that shouldn't yank the user's scroll position every time. Bumped
  // once when the parse lands and once more if the duplicate / total-line
  // checks then add questions, since those grow the panel downward.
  const resultsRef = useRef<HTMLDivElement>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const actionAreaRef = useRef<HTMLDivElement>(null);
  const parseSeqRef = useRef(0);
  const [scrollTrigger, setScrollTrigger] = useState(0);
  // Bumped whenever an import attempt reports back (success, pick-limit
  // pause or refusal): the outcome renders at the top of the Match results
  // card, the Import button that produced it sits at the bottom.
  const [outcomeTrigger, setOutcomeTrigger] = useState(0);
  // The panel's "Answered" list, opened on demand ("Change below" on a row).
  const [answeredOpen, setAnsweredOpen] = useState(false);

  useEffect(() => {
    if (scrollTrigger === 0) return;
    const area = actionAreaRef.current;
    if (!area) return;
    // Taller than the screen: land on its first question, not its last.
    scrollToElement(area, area.getBoundingClientRect().height > window.innerHeight ? "start" : "end");
  }, [scrollTrigger]);

  useEffect(() => {
    if (outcomeTrigger === 0) return;
    resultsHeadingRef.current?.focus({ preventScroll: true });
    scrollToElement(resultsRef.current, "start");
  }, [outcomeTrigger]);

  // "Answer below" on a row: bring that question into view and focus it.
  function jumpToQuestion(id: string, answered = false) {
    if (answered) setAnsweredOpen(true);
    // After React has rendered the (possibly just-opened) answered list.
    setTimeout(() => {
      const el = document.getElementById(id) ?? actionAreaRef.current;
      el?.focus({ preventScroll: true });
      scrollToElement(el, "center");
    }, 0);
  }

  // Roster full names for parseCatalog's findAmbiguousNickname player-prop
  // guard (see that function's own comment in parse-catalog.ts) - fetched
  // once (a ref, not state, so a re-render never restarts it) and reused
  // across every re-parse in this session, same "fetch once per import
  // session" shape existingCapperNames itself already has as a prop. Kicked
  // off eagerly on mount, below, so it's likely already settled by the time
  // the user pastes text and clicks Parse, rather than adding to that click's
  // latency. A failed fetch resolves to `undefined`, NOT an empty array -
  // parseCatalog treats `undefined` as "no roster data available, behave
  // exactly as if this guard didn't exist", so a fallback failure here can
  // only ever widen back to today's behavior, never partially suppress
  // anything on incomplete data.
  const rosterFullNamesRef = useRef<Promise<string[] | undefined> | null>(null);
  function getRosterFullNames(): Promise<string[] | undefined> {
    if (!rosterFullNamesRef.current) {
      rosterFullNamesRef.current = getNflRosterFullNamesAction().catch(() => undefined);
    }
    return rosterFullNamesRef.current;
  }
  useEffect(() => {
    getRosterFullNames();
  }, []);

  const existingLower = existingCapperNames.map((n) => n.toLowerCase());

  function fuzzySuggestionFor(rawCapperName: string): string | null {
    // A pair answered on an earlier import is not asked again; a pair never answered always is.
    const r = resolveCapperNameSuggestion(rawCapperName, existingCapperNames, nameDecisions);
    return r.suggestion && !r.remembered ? r.suggestion : null;
  }

  // The name actually used at import/preview time - the fuzzy match's target
  // once confirmed, otherwise the raw parsed name unchanged.
  function resolvedCapperName(rawCapperName: string): string {
    return resolveWithRemembered(capperFuzzyChoices, rawCapperName);
  }

  // This import's own answer wins; otherwise a previously remembered "same" answer maps the name to the saved capper.
  function resolveWithRemembered(choices: Record<string, string>, raw: string): string {
    if (choices[raw]) return resolveCapperName(choices, raw, CONFIRMED_NEW);
    const r = resolveCapperNameSuggestion(raw, existingCapperNames, nameDecisions);
    return r.suggestion && r.remembered === "SAME" ? r.suggestion : raw;
  }

  // parseCatalog itself stays a pure sync function (unchanged) - everything
  // it can't resolve on its own (an ambiguous team name like "Cardinals")
  // then runs through the auto-resolution hierarchy: this same-import's
  // remembered answers -> live schedule (does exactly one candidate have a
  // game today) -> calendar season as a fallback -> pick-text context, in
  // that order, before anything is shown to the user as a question. See
  // lib/ambiguous-hierarchy.ts for the actual hierarchy.
  async function handleParse(source?: string) {
    const pasted = source ?? text;
    setResult(null);
    setEnrichedOdds({});
    setMatchedGames({});
    setDuplicateFlags({});
    setDuplicateChoices({});
    setDupChecksPending(0);
    setDupCheckFailed(false);
    setTotalLineFlags({});
    setTotalLineChoices({});
    setFarFutureChoices({});
    setAnsweredOpen(false);
    setResolving(true);
    reviewRequestRef.current = crypto.randomUUID();
    const parseSeq = ++parseSeqRef.current;
    // Teams known only from the live NCAAF game feed (FCS schools) - see
    // getImportFeedTeamsAction. A failed fetch parses without them.
    const [rosterFullNames, feedTeams] = await Promise.all([
      getRosterFullNames(),
      getImportFeedTeamsAction().catch(() => undefined),
    ]);
    const {
      picks: items,
      unresolved,
      unresolvedCapperNames,
      droppedAsHeaders,
      slips: parsedSlips,
    } = parseCatalog(pasted, existingCapperNames, rosterFullNames, feedTeams);
    // A slip's legs are matched back to their picks by text on every render, after recovery and questions; a new
    // parse starts every slip at its default choice.
    setSlips(parsedSlips);
    setSlipChoices({});
    // Last-resort pass: hand the lines parseCatalog couldn't place to the
    // server, which checks them against the real team names on today's live
    // schedule + odds board (see recoverUnresolvedPicksAction). Only an
    // exact-one match is recovered; anything ambiguous or unmatched stays in
    // the manual list. parseCatalog itself is untouched.
    let effectiveItems = items;
    let unresolvedAfter = unresolved;
    let recovered: ParsedPick[] = [];
    let recoveryRan = true;
    let recoveryReasons: Record<string, string> = {};
    setUnresolvedReasons({});
    if (unresolved.length > 0) {
      try {
        const res = await recoverUnresolvedPicksAction(pasted, existingCapperNames);
        recovered = res.recovered;
        effectiveItems = [...items, ...recovered];
        unresolvedAfter = res.stillUnresolved;
        recoveryReasons = res.reasons;
        setUnresolvedReasons(res.reasons);
      } catch {
        // Best-effort - a fallback failure just leaves every line unresolved,
        // exactly as before this pass existed.
        recoveryRan = false;
      }
    }
    setUnresolvedLines(unresolvedAfter);
    // Skipped-line log (fire-and-forget, once per paste): everything parsing
    // failed to turn into a pick. The action swallows its own errors and
    // takes the user from the session, so this can't affect the import.
    const capperForUnresolved = new Map<string, string>();
    unresolved.forEach((line, i) => {
      if (!capperForUnresolved.has(line)) capperForUnresolved.set(line, unresolvedCapperNames[i] ?? "");
    });
    const silent = droppedAsHeaders.map((l) => ({ ...l, reason: "Read as a capper header but looks like a pick" }));
    if (silent.length > 0 || unresolvedAfter.length > 0) {
      void logParseSkippedLinesAction({
        silent,
        unresolved: unresolvedAfter.map((t) => ({ text: t, capperName: capperForUnresolved.get(t) ?? "", reason: recoveryReasons[t] })),
        recoveryRan,
      }).catch(() => {});
    }
    // A pick with no capper header above it is held back, never imported
    // under a placeholder: the user is asked to add the capper's name.
    const pickSplit = splitByCapper(effectiveItems);
    setNoCapperLines(pickSplit.noCapper);
    // autoResolveAmbiguousPicks preserves array order and length, so each
    // recovered pick keeps its slot in pickSplit.withCapper.
    const recoveredSet = new Set(recovered);
    setRecoveredIndices(new Set(pickSplit.withCapper.flatMap((p, i) => (recoveredSet.has(p) ? [i] : []))));
    const outcome = await autoResolveAmbiguousPicks(pickSplit.withCapper, ambiguousChoices);
    setResolving(false);
    setParsed(outcome.picks);
    moveToUnresolved(outcome.picks);
    setAmbiguityLog(outcome.logs.map((l) => ({ key: l.ambiguousName, sport: l.resolvedSport, method: l.method, count: l.pickCount })));
    setScrollTrigger((v) => v + 1);
    // Merges both automatic decisions from this pass AND anything carried in
    // from priorChoices - so a decision made just now also survives a later
    // re-parse of edited text within the same import.
    if (Object.keys(outcome.decisions).length > 0) {
      setAmbiguousChoices((prev) => ({ ...prev, ...outcome.decisions }));
    }
    const resolvedEntries = outcome.picks.map((p, idx) => ({ p, idx })).filter((e) => !e.p.ambiguous && !e.p.unresolvedReason);
    fetchOddsFor(resolvedEntries);
    // Questions these two checks raise land in the panel after the first
    // scroll - follow it down once more if any did (and no newer parse has
    // started since).
    void Promise.allSettled([checkDuplicatesFor(resolvedEntries), checkTotalLinesFor(resolvedEntries)]).then((checks) => {
      const raised = checks.some((c) => c.status === "fulfilled" && c.value > 0);
      if (raised && parseSeqRef.current === parseSeq) setScrollTrigger((v) => v + 1);
    });
  }

  // The parser is client-side only and can't see live odds, so every pick
  // without an explicit price shows the -110 default at first - fetch the
  // same real-price lookup the actual import uses and merge it in once it
  // resolves, so the preview matches what importing will actually save.
  // Keyed by each pick's index in `parsed` (not its position among valid
  // picks) so a later single-pick refetch - e.g. after resolving an
  // ambiguous team - can merge in without invalidating odds already fetched
  // for every other row, which a valid-picks-position key would do the
  // moment resolution shifts everything after it.
  function fetchOddsFor(entries: { p: ParsedPick; idx: number }[]) {
    if (entries.length === 0) return;
    setLoadingOdds(true);
    previewBulkImportMatches(
      entries.map((e) => ({
        sportName: e.p.sportName,
        betType: e.p.betType,
        hasExplicitOdds: e.p.hasExplicitOdds,
        odds: e.p.odds,
        totalSide: e.p.totalSide,
        teamNicknames: e.p.teamNicknames,
        description: e.p.description,
        gameNumber: e.p.gameNumber,
        period: e.p.period,
        ...leagueSignalsOf(e.p),
      }))
    )
      .then(({ odds, games, leagues = {}, leagueHolds = {} }) => {
        // The league check (bulk-import-core.ts): a row it moved shows in its new league; a row it could not place
        // becomes the team question above the list, answered before import like any shared name. Absent from a server
        // still on the previous version (a page open across a deploy): nothing to apply.
        if (Object.keys(leagues).length > 0 || Object.keys(leagueHolds).length > 0) {
          setParsed((prev) =>
            prev
              ? prev.map((p, idx) => {
                  const pos = entries.findIndex((e) => e.idx === idx && e.p === p);
                  if (pos < 0) return p;
                  if (leagueHolds[pos]) return asLeagueQuestion(p, leagueHolds[pos]);
                  return leagues[pos] ? { ...p, ...leagues[pos] } : p;
                })
              : prev
          );
        }
        setEnrichedOdds((prev) => {
          const next = { ...prev };
          for (const [posKey, value] of Object.entries(odds)) {
            const globalIdx = entries[Number(posKey)]?.idx;
            if (globalIdx !== undefined) next[globalIdx] = value;
          }
          return next;
        });
        setMatchedGames((prev) => {
          const next = { ...prev };
          for (const [posKey, value] of Object.entries(games)) {
            const globalIdx = entries[Number(posKey)]?.idx;
            if (globalIdx !== undefined) next[globalIdx] = value;
          }
          return next;
        });
      })
      .finally(() => setLoadingOdds(false));
  }

  // Checks each entry against this user's already-logged picks for the same
  // capper + game + bet type/side + game segment (see checkDuplicatePicksAction
  // for the exact definition). Needs the resolved capper name, so this is re-run
  // whenever a fuzzy-match choice is confirmed, not just once at parse time -
  // duplicate detection can only match an existing capper once we know which
  // saved capper this pick's name actually refers to. Same index-remapping
  // as fetchOddsFor: results come back keyed by position within `entries`,
  // remapped here to each pick's real position in `parsed`.
  // Resolves to how many picks were flagged.
  //
  // `fuzzyChoices` is the capper-name choices to check under. A caller that
  // has just set a choice passes the NEW map - capperFuzzyChoices itself is
  // still the old one until the next render (see resolveCapperName).
  //
  // Import stays disabled while any of these is running, and a check that
  // errors or times out blocks the import until it is retried - it never
  // resolves to "no duplicates". Results of a check started for an earlier
  // parse are dropped.
  function checkDuplicatesFor(
    entries: { p: ParsedPick; idx: number }[],
    fuzzyChoices: Record<string, string> = capperFuzzyChoices
  ): Promise<number> {
    if (entries.length === 0) return Promise.resolve(0);
    const parseSeq = parseSeqRef.current;
    const current = () => parseSeqRef.current === parseSeq;
    setDupChecksPending((n) => n + 1);
    const check = checkDuplicatePicksAction(
      entries.map((e) => ({
        capperName: resolveWithRemembered(fuzzyChoices, e.p.capperName),
        sportName: e.p.sportName,
        betType: e.p.betType,
        odds: e.p.odds,
        hasExplicitOdds: e.p.hasExplicitOdds,
        totalSide: e.p.totalSide,
        teamNicknames: e.p.teamNicknames,
        description: e.p.description,
        period: e.p.period,
        gameNumber: e.p.gameNumber,
        ...leagueSignalsOf(e.p),
      }))
    );
    return withTimeout(check, DUPLICATE_CHECK_TIMEOUT_MS, "The duplicate check timed out.")
      .then(
        (flags) => {
          if (!current()) return 0;
          setDuplicateFlags((prev) => {
            const next = { ...prev };
            // A re-check replaces these picks' earlier answer (their capper may
            // have just changed), it does not add to it.
            for (const e of entries) delete next[e.idx];
            for (const [posKey, flag] of Object.entries(flags)) {
              const globalIdx = entries[Number(posKey)]?.idx;
              if (globalIdx !== undefined) next[globalIdx] = flag;
            }
            return next;
          });
          return Object.keys(flags).length;
        },
        (err) => {
          console.error("[bulk-import] duplicate check failed", err);
          if (current()) setDupCheckFailed(true);
          return 0;
        }
      )
      .finally(() => {
        if (current()) setDupChecksPending((n) => Math.max(0, n - 1));
      });
  }

  // Re-runs the duplicate check for every pick after a failure.
  function retryDuplicateCheck() {
    setDupCheckFailed(false);
    void checkDuplicatesFor(validEntries);
  }

  // Flags TOTAL picks with no parseable number in their own text and shows
  // the real market line found for that specific game - same index-remapping
  // as fetchOddsFor/checkDuplicatesFor. Server-side (previewMissingTotalLines)
  // already skips anything with a real number already present, so this never
  // second-guesses a capper's own (possibly alternate) line.
  function checkTotalLinesFor(entries: { p: ParsedPick; idx: number }[]): Promise<number> {
    if (entries.length === 0) return Promise.resolve(0);
    return previewMissingTotalLines(
      entries.map((e) => ({
        sportName: e.p.sportName,
        betType: e.p.betType,
        hasExplicitOdds: e.p.hasExplicitOdds,
        odds: e.p.odds,
        totalSide: e.p.totalSide,
        teamNicknames: e.p.teamNicknames,
        description: e.p.description,
        gameNumber: e.p.gameNumber,
        ...leagueSignalsOf(e.p),
      }))
    ).then((flags) => {
      setTotalLineFlags((prev) => {
        const next = { ...prev };
        for (const [posKey, flag] of Object.entries(flags)) {
          const globalIdx = entries[Number(posKey)]?.idx;
          if (globalIdx !== undefined) next[globalIdx] = flag;
        }
        return next;
      });
      return Object.keys(flags).length;
    });
  }

  // Answering once resolves every pick sharing this ambiguous team in the
  // current paste, not just the one the prompt happened to be shown for -
  // this is what stops "Cardinals?" from being asked once per pick. The
  // choice also lands in ambiguousChoices (STEP 4 memory), so it's honored
  // automatically if the user edits the text and re-parses.
  // Picks resolveAmbiguousPick could not place under the chosen sport (unresolvedReason) join
  // the "couldn't be identified" list with that reason.
  function moveToUnresolved(picks: ParsedPick[]) {
    const flagged = picks.filter((p) => p.unresolvedReason);
    if (flagged.length === 0) return;
    setUnresolvedLines((prev) => [...prev, ...flagged.map((p) => p.raw).filter((raw) => !prev.includes(raw))]);
    setUnresolvedReasons((prev) => ({ ...prev, ...Object.fromEntries(flagged.map((p) => [p.raw, p.unresolvedReason!])) }));
  }

  function resolveAmbiguousGroup(key: string, choice: AmbiguousOption) {
    if (!parsed) return;
    setAmbiguousChoices((prev) => ({ ...prev, [key]: choice }));
    const newlyResolved: { p: ParsedPick; idx: number }[] = [];
    const next = parsed.map((p, idx) => {
      if (p.ambiguousKey !== key || !p.ambiguous) return p;
      // The person chose the league: the import's league check never second-guesses it.
      const resolved = { ...resolveAmbiguousPick(p, choice), leagueChosen: true };
      if (!resolved.unresolvedReason) newlyResolved.push({ p: resolved, idx });
      return resolved;
    });
    setParsed(next);
    moveToUnresolved(next.filter((p, idx) => p.unresolvedReason && parsed[idx] !== p));
    if (newlyResolved.length > 0) {
      setAmbiguityLog((prev) => [...prev, { key, sport: choice.sport, method: "user", count: newlyResolved.length }]);
    }
    // Every newly resolved row, the capper's-own-odds ones too: each needs its matched game for the far-future check.
    if (newlyResolved.length > 0) fetchOddsFor(newlyResolved);
    if (newlyResolved.length > 0) checkDuplicatesFor(newlyResolved);
    if (newlyResolved.length > 0) checkTotalLinesFor(newlyResolved);
  }

  // A pick answered as a sport its "1P"/"2P"/"3P" can't belong to stays in `parsed` (every
  // index-keyed flag below keeps its slot) but is listed with the unresolved lines instead.
  const allEntries = (parsed ?? []).map((p, idx) => ({ p, idx })).filter((e) => !e.p.unresolvedReason);
  const validEntries = allEntries.filter((e) => !e.p.ambiguous);
  const ambiguousEntries = allEntries.filter((e) => e.p.ambiguous);
  const validPicks = validEntries.map((e) => e.p);
  // Reason labels/counts for the "couldn't be identified" list - derived in
  // lib/bulk-import-summary.ts (the count itself stays totalSkipped's
  // unresolvedLines.length).
  const unresolvedEntries = describeUnresolvedLines(unresolvedLines, unresolvedReasons);
  const unresolvedBreakdown = unresolvedReasonBreakdown(unresolvedEntries);

  // A flagged duplicate is excluded from the import by default - "Skip" just
  // confirms that exclusion explicitly, "Import anyway" is the only way back
  // in. Every other valid pick imports normally, same as before this feature
  // existed - only the flagged ones ever need a decision. (Rule lives in
  // duplicate-pick-detection.ts so it's covered by that module's test.)
  function isPendingOrSkippedDuplicate(idx: number): boolean {
    return isSkippedAsDuplicate(Boolean(duplicateFlags[idx]), duplicateChoices[idx]);
  }
  // Same default-excluded-until-confirmed shape as duplicates - a flagged
  // auto-filled total line never imports until the user explicitly confirms
  // it (or explicitly skips the pick instead). Delegates to the shared pure
  // predicate (lib/bulk-import-summary.ts) so the toast's category
  // partitioning (see handleImport) uses the exact same rule.
  function isPendingOrRejectedTotalLine(idx: number): boolean {
    return isPendingOrRejectedTotalLineShared(Boolean(totalLineFlags[idx]), totalLineChoices[idx]);
  }
  // A pick matched to a game past its sport's far-future threshold - judged against the moment it is shown.
  function isFarFutureFlagged(e: { p: ParsedPick; idx: number }): boolean {
    const game = matchedGames[e.idx];
    return Boolean(game) && isFarFutureGame(e.p.sportName, game.gameTime, Date.now());
  }
  function isPendingOrSkippedFarFuture(e: { p: ParsedPick; idx: number }): boolean {
    return isFarFutureFlagged(e) && farFutureChoices[e.idx] !== "import";
  }
  // Each slip's legs among the rows, whether it can be imported as a parlay, and the choice in force: the user's,
  // else parlay when supported, else singles. A slip imported as a parlay takes its legs out of the single picks.
  // An MLP (slip.mlp) has no choice: it is one pick when ready (mlpSupport), else held - its legs are never singles.
  const slipViews = matchSlipLegs(slips, allEntries).map((g) => {
    const legs = g.legIdx.map((i) => (i === null ? null : (parsed?.[i] ?? null)));
    if (g.slip.mlp) {
      return { ...g, legs, support: mlpSupport(g.slip, legs), choice: "mlp" as const, totalOdds: mlpDisplayOdds(g.slip, legs) };
    }
    const support = slipParlaySupport(g.slip.size, legs);
    return { ...g, legs, support, choice: effectiveSlipChoice(support, slipChoices[g.key]), totalOdds: slipTotalOdds(legs) };
  });
  const slipParlays = slipViews.filter((v) => v.choice === "parlay");
  const readyMlps = slipViews.filter((v) => v.choice === "mlp" && v.support.ok);
  const heldMlps = slipViews.filter((v) => v.choice === "mlp" && !v.support.ok);
  // Slips with a leg not read or not answered (slipMissingLeg): nothing of them is imported unless singles is chosen.
  const heldSlips = slipViews.filter((v) => v.choice === "held");
  // Legs that never go in as single picks: a slip imported as a parlay, a held slip, and every MLP (ready or held).
  const parlayLegIdx = new Set(
    slipViews.filter((v) => v.choice !== "singles").flatMap((v) => v.legIdx.filter((i): i is number => i !== null))
  );
  const slipLegIdx = new Set(slipViews.flatMap((v) => v.legIdx.filter((i): i is number => i !== null)));
  const includedEntries = validEntries.filter(
    (e) =>
      !parlayLegIdx.has(e.idx) &&
      !isPendingOrSkippedDuplicate(e.idx) &&
      !isPendingOrRejectedTotalLine(e.idx) &&
      !isPendingOrSkippedFarFuture(e)
  );
  const includedPicks = includedEntries.map((e) => e.p);
  // Every flagged duplicate that won't be imported - the user's explicit
  // "Skip" and the never-answered default alike. Drives both the pre-import
  // button hint and the post-import summary.
  const skippedDuplicateEntries = validEntries.filter((e) => !parlayLegIdx.has(e.idx) && isPendingOrSkippedDuplicate(e.idx));
  // Every resolved pick's review state, in the shape lib/bulk-import-summary.ts
  // partitions - the one input behind both the Import button's count and the
  // post-import skip summary.
  const reviewStates: ReviewPickState[] = validEntries.filter((e) => !parlayLegIdx.has(e.idx)).map((e) => ({
    idx: e.idx,
    hasDuplicateFlag: Boolean(duplicateFlags[e.idx]),
    duplicateChoice: duplicateChoices[e.idx],
    hasTotalLineFlag: Boolean(totalLineFlags[e.idx]),
    totalLineChoice: totalLineChoices[e.idx],
  }));
  const dedupeLabel = (p: ParsedPick) =>
    resolvedCapperName(p.capperName) + " - " + leagueLabel(p.sportName) + " - " + p.description;

  // One prompt per unique ambiguous team name in this paste, not per pick -
  // groups every entry sharing an ambiguousKey (e.g. every "Cardinals" pick)
  // behind a single question with a count, instead of asking 12 times.
  const ambiguousGroups: { key: string; options: AmbiguousOption[]; sampleRaw: string; count: number; cappers: string[] }[] = [];
  {
    const byKey = new Map<string, { options: AmbiguousOption[]; sampleRaw: string; count: number; cappers: string[] }>();
    for (const { p } of ambiguousEntries) {
      const key = p.ambiguousKey!;
      const capper = resolvedCapperName(p.capperName);
      const existing = byKey.get(key);
      if (existing) {
        existing.count += 1;
        if (!existing.cappers.includes(capper)) existing.cappers.push(capper);
      } else byKey.set(key, { options: p.ambiguous!, sampleRaw: p.raw, count: 1, cappers: [capper] });
    }
    for (const [key, v] of byKey.entries()) ambiguousGroups.push({ key, ...v });
  }

  // One prompt per distinct raw capper name in this paste, not per pick row -
  // asking "did you mean X?" once per capper, even if they posted 10 picks.
  const pendingFuzzySuggestions = Array.from(new Set(validPicks.map((p) => p.capperName)))
    .filter((name) => !(name in capperFuzzyChoices))
    .map((name) => ({ name, suggestion: fuzzySuggestionFor(name) }))
    .filter((e): e is { name: string; suggestion: string } => e.suggestion !== null);

  // On the Screenshot tab a question left unanswered goes to Needs review instead of being dropped.
  const openQuestions: { e: { p: ParsedPick; idx: number }; kind: OpenQuestionKind }[] =
    mode !== "screenshot"
      ? []
      : allEntries.flatMap((e) => {
          if (parlayLegIdx.has(e.idx)) return [];
          const totalFlag = totalLineFlags[e.idx];
          const kind = openQuestionFor({
            idx: e.idx,
            ambiguous: Boolean(e.p.ambiguous),
            duplicateSkipped: isPendingOrSkippedDuplicate(e.idx),
            totalLine: totalFlag ? { inferredLine: totalFlag.inferredLine, reason: totalFlag.reason, choice: totalLineChoices[e.idx] } : undefined,
            farFuture: isFarFutureFlagged(e) ? { choice: farFutureChoices[e.idx] } : undefined,
          });
          return kind ? [{ e, kind }] : [];
        });

  function toQuestion({ e, kind }: (typeof openQuestions)[number]): ScreenshotQuestion {
    const pick = { ...e.p, capperName: resolvedCapperName(e.p.capperName) };
    if (kind === "MISSING_TOTAL_LINE") {
      const flag = totalLineFlags[e.idx];
      return { type: kind, pick, inferredLine: flag.inferredLine, reason: flag.reason };
    }
    if (kind === "FAR_FUTURE_GAME") return { type: kind, pick };
    // A near-miss capper question left open too is asked together with the team.
    const suggestion = e.p.capperName in capperFuzzyChoices ? null : fuzzySuggestionFor(e.p.capperName);
    return { type: kind, pick, ...(suggestion ? { capperSuggestion: suggestion } : {}) };
  }

  async function handleImport() {
    // Never import on a duplicate check that is still running or that failed.
    if (duplicateCheckBlocksImport(dupCheckStatus)) return;
    // Runs even at 0 included picks as long as there's something to report -
    // re-pasting an already-imported catalog leaves nothing to import but
    // still needs the "all N skipped as duplicates" outcome shown.
    if (includedPicks.length === 0 && skippedDuplicateEntries.length === 0 && readyMlps.length === 0 && slipParlays.length === 0 && openQuestions.length === 0) return;
    // Snapshot before the request - the preview (and these lists) are
    // cleared on success, and none of these picks are ever sent to the
    // server so it can't report them back. Covers every pre-submit skip
    // category still outstanding right now, at the moment Import is
    // clicked - a pick the user already resolved via a prompt (e.g. picked
    // "San Francisco Giants (MLB)" for an ambiguous Giants pick) is by this
    // point back in `validEntries`/`includedEntries` and correctly absent
    // from all of these.
    const skippedDuplicates = skippedDuplicateEntries.map((e) => dedupeLabel(e.p));
    const skippedAmbiguous = ambiguousEntries.map((e) => e.p.capperName + ' - "' + e.p.raw + '"');
    const skippedUnresolvedLines = unresolvedLines;
    const skippedNoCapper = noCapperLines;
    // totalLinePendingIdx deliberately excludes anything already counted in
    // skippedDuplicateEntries (see partitionReviewEntries) - a pick flagged
    // for both reasons at once must land in exactly one category, or the
    // toast total would double-count it.
    const { totalLinePendingIdx } = partitionReviewEntries(reviewStates);
    const totalLinePendingIdxSet = new Set(totalLinePendingIdx);
    const skippedTotalLinePending = validEntries
      .filter((e) => totalLinePendingIdxSet.has(e.idx))
      .map((e) => dedupeLabel(e.p));
    // Counted once: a pick already skipped as a duplicate or for its total line stays in that category.
    const skippedFarFuture = validEntries
      .filter((e) => !parlayLegIdx.has(e.idx) && isPendingOrSkippedFarFuture(e) && !isPendingOrSkippedDuplicate(e.idx) && !totalLinePendingIdxSet.has(e.idx))
      .map((e) => dedupeLabel(e.p));
    setImportError(null);
    // Same check the server makes (bulkImportPicksAction), run first so an
    // oversized paste is refused instantly and never sends the whole payload.
    const capError = importRowCapError(includedEntries.length);
    if (capError) {
      setImportError(capError);
      setOutcomeTrigger((v) => v + 1);
      return;
    }
    setImporting(true);
    // Sequential, not Promise.all: both actions independently do "find this
    // capper by normalized name, else create" against their own snapshot of
    // existingCappers - running them concurrently could let a brand-new
    // capper who appears ONLY via an MLP parlay in this same paste (or in
    // both a pick and a parlay) get created twice before either write
    // commits. Awaiting the picks import first means the parlay import's own
    // capper lookup always sees it.
    const res = await bulkImportPicksAction(
      includedEntries.map(({ p, idx }) => ({
        capperName: resolvedCapperName(p.capperName),
        sportName: p.sportName,
        description: p.description,
        betType: p.betType,
        odds: p.odds,
        hasExplicitOdds: p.hasExplicitOdds,
        totalSide: p.totalSide,
        teamNicknames: p.teamNicknames,
        units: p.units,
        period: p.period,
        inferredLine: totalLineChoices[idx] === "confirm" ? totalLineFlags[idx]?.inferredLine : undefined,
        gameNumber: p.gameNumber,
        ...leagueSignalsOf(p),
        // The explicit "Import anyway" on a pick the preview flagged. The
        // server refuses any duplicate that does not carry it.
        overrideDuplicate: Boolean(duplicateFlags[idx]) && duplicateChoices[idx] === "import",
        // The explicit "Yes, this game" on a far-future warning. The server holds any far-future pick without it.
        confirmFarFuture: farFutureChoices[idx] === "import",
      })),
      skippedDuplicateEntries.map((e) => ({
        capperName: resolvedCapperName(e.p.capperName),
        sportName: e.p.sportName,
        raw: e.p.raw,
      })),
      ambiguityLog
    );
    // A refused picks import must not let the parlay import run on its own.
    if (!res.success) {
      setImporting(false);
      setImportError(res.error);
      setOutcomeTrigger((v) => v + 1);
      return;
    }
    // Slips the user is importing as a parlay: always two matched game-line legs (slipParlaySupport), through the same
    // MLP import, with each leg's written line and odds kept (linesAsWritten).
    const slipParlayItems: BulkImportParlayItem[] = slipParlays.map((v) => {
      const legs = v.legs as ParsedPick[];
      return {
        capperName: resolvedCapperName(legs[0].capperName),
        units: v.slip.units ?? 1,
        linesAsWritten: true,
        legs: legs.map((p) => ({
          sportName: p.sportName,
          description: p.description,
          betType: p.betType,
          odds: p.odds,
          hasExplicitOdds: p.hasExplicitOdds,
          totalSide: p.totalSide,
          teamNicknames: p.teamNicknames,
          period: p.period,
          gameNumber: p.gameNumber,
          raw: p.raw,
        })) as [BulkImportParlayLegItem, BulkImportParlayLegItem],
      };
    });
    const parlayRes = slipParlayItems.length > 0 ? await bulkImportParlaysAction(slipParlayItems) : null;
    // MLPs (lib/mlp.ts): each one pick with its legs, every leg resolved like a single pick on the server.
    const mlpItems: MlpImportItem[] = readyMlps.map((v) => {
      const legs = v.legs as ParsedPick[];
      return {
        capperName: resolvedCapperName(v.slip.capperName),
        units: v.slip.units ?? 1,
        lineText: v.slip.source ?? legs.map((p) => p.raw).join(" + "),
        statedOdds: v.slip.odds ?? null,
        legs: legs.map((p, k) => ({
          sportName: p.sportName,
          description: p.description,
          betType: p.betType,
          odds: p.odds,
          hasExplicitOdds: p.hasExplicitOdds,
          totalSide: p.totalSide,
          teamNicknames: p.teamNicknames,
          period: p.period,
          gameNumber: p.gameNumber,
          raw: p.raw,
          ...(v.legIdx[k] !== null && totalLineChoices[v.legIdx[k]!] === "confirm" ? { inferredLine: totalLineFlags[v.legIdx[k]!]?.inferredLine } : {}),
        })),
      };
    });
    const mlpRes = mlpItems.length > 0 ? await bulkImportMlpsAction(mlpItems) : null;
    setImporting(false);
    if (res.success) {
      // Only after the import went through, and never when the pick limit stopped it: the preview stays for a retry.
      const toPark = res.pickLimitBlocked ? [] : openQuestions;
      // Picks the server held for a game days away that the preview had not flagged are unanswered too.
      const heldEntries =
        mode === "screenshot" && !res.pickLimitBlocked ? (res.farFutureHeldIndexes ?? []).map((i) => includedEntries[i]) : [];
      // Picks the server held for their league (the line did not settle football or basketball): the team question.
      const leagueHeldEntries =
        mode === "screenshot" && !res.pickLimitBlocked
          ? (res.leagueHeldItems ?? []).map((h) => {
              const e = includedEntries[h.index];
              return { e: { p: asLeagueQuestion(e.p, h), idx: e.idx }, kind: "AMBIGUOUS" as const };
            })
          : [];
      const sending = [...toPark, ...heldEntries.map((e) => ({ e, kind: "FAR_FUTURE_GAME" as const })), ...leagueHeldEntries];
      let sentToReview: string[] = [];
      let reviewFailed = false;
      const parkedIdx = new Set<number>();
      if (sending.length > 0) {
        setImporting(true);
        try {
          const parked = await parkScreenshotQuestionsAction({
            requestId: reviewRequestRef.current,
            text,
            importedCount: res.imported,
            questions: sending.map(toQuestion),
          });
          if (parked.ok) {
            for (const i of parked.queued) parkedIdx.add(sending[i].e.idx);
            sentToReview = parked.queued.map((i) => sending[i].e.p.capperName + ' - "' + sending[i].e.p.raw + '"');
          } else reviewFailed = true;
        } catch {
          reviewFailed = true;
        }
        setImporting(false);
      }
      // A pick now in Needs review is not "skipped": drop it from the skipped lists.
      const notParked = (entries: { p: ParsedPick; idx: number }[], label: (p: ParsedPick) => string, listed: string[]) => {
        const gone = entries.filter((e) => parkedIdx.has(e.idx)).map((e) => label(e.p));
        return listed.filter((item) => {
          const at = gone.indexOf(item);
          if (at >= 0) gone.splice(at, 1);
          return at < 0;
        });
      };
      const leftAmbiguous = notParked(ambiguousEntries, (p) => p.capperName + ' - "' + p.raw + '"', skippedAmbiguous);
      const leftTotalLine = notParked(validEntries, dedupeLabel, skippedTotalLinePending);
      const leftFarFuture = notParked(validEntries, dedupeLabel, skippedFarFuture);
      const parkedHeld = new Set(heldEntries.flatMap((e, i) => (parkedIdx.has(e.idx) ? [i] : [])));
      const leftHeld = res.farFutureHeld.filter((_, i) => !(heldEntries.length > 0 && parkedHeld.has(i)));
      const parkedLeague = new Set(leagueHeldEntries.flatMap(({ e }, i) => (parkedIdx.has(e.idx) ? [i] : [])));
      // `?? []`: a server still on the previous version (a page open across a deploy) sends no leagueHeld.
      const serverLeagueHeld = res.leagueHeld ?? [];
      const leftLeagueHeld = serverLeagueHeld.filter((_, i) => !parkedLeague.has(i));
      const parkedHeldCount = res.farFutureHeld.length - leftHeld.length + (serverLeagueHeld.length - leftLeagueHeld.length);
      setResult({
        imported: res.imported,
        skipped: res.skipped - parkedHeldCount,
        totalSkipped: totalSkipped({
          unresolvedLines: skippedUnresolvedLines,
          ambiguousUnanswered: leftAmbiguous,
          totalLinePending: leftTotalLine,
          duplicates: skippedDuplicates,
          noCapper: skippedNoCapper,
          farFuture: leftFarFuture,
          // The server counts its held picks as skipped; the ones now in review are not.
          serverSkipped: res.skipped - parkedHeldCount,
        }),
        errors: res.errors,
        unmatchedGames: res.unmatchedGames,
        doubleheaderBothFinal: res.doubleheaderBothFinal,
        skippedDuplicates,
        serverDuplicates: res.duplicatesSkipped,
        skippedUnresolvedLines,
        skippedNoCapper,
        skippedAmbiguous: leftAmbiguous,
        skippedTotalLinePending: leftTotalLine,
        skippedFarFuture: leftFarFuture,
        farFutureHeld: leftHeld,
        leagueHeld: leftLeagueHeld,
        sentToReview,
        reviewFailed,
        enteredLive: res.enteredLive,
        pickLimitBlocked: res.pickLimitBlocked,
        parlaysImported: parlayRes?.success ? parlayRes.imported : 0,
        unmatchedParlays: parlayRes?.success ? parlayRes.unmatchedParlays : [],
        heldSlips: heldSlips.map((v) => resolvedCapperName(v.slip.capperName) + " - " + v.slip.size + "-leg parlay: " + v.slip.legs.join(" + ")),
        parlayErrors: [
          ...(parlayRes && !parlayRes.success ? [parlayRes.error] : parlayRes?.success ? parlayRes.errors : []),
          ...(mlpRes && !mlpRes.success ? [mlpRes.error] : mlpRes?.success ? [...mlpRes.errors, ...(mlpRes.pickLimitBlocked ? [mlpRes.pickLimitBlocked.message] : [])] : []),
        ],
        mlpsImported: mlpRes?.success ? mlpRes.imported : 0,
        unmatchedMlps: [
          // Held on this screen: nothing of them was imported.
          ...heldMlps.map((v) => resolvedCapperName(v.slip.capperName) + " - " + (v.slip.source ?? v.slip.legs.join(" + ")) + ": " + (v.support.ok ? "" : v.support.reason)),
          ...(mlpRes?.success ? [...mlpRes.unmatched, ...mlpRes.duplicates.map((d) => d + " (already logged)")] : []),
        ],
      });
      // Blocked by the pick limit means nothing was imported - keep the
      // pasted text and preview in place so upgrading and retrying doesn't
      // require re-pasting the whole catalog.
      if (!res.pickLimitBlocked) {
        setParsed(null);
    setSlips([]);
        setUnresolvedLines([]);
        setNoCapperLines([]);
        setUnresolvedReasons({});
        // Kept when sending to review failed, so the same text can be previewed again (saved picks show as duplicates).
        if (!reviewFailed) {
          setText("");
          if (mode === "screenshot") setShotClearSignal((v) => v + 1);
        }
      }
      setOutcomeTrigger((v) => v + 1);
    }
  }

  // ---- Presentation only below: everything above decides what imports. ----

  // 1 = paste, 2 = reviewing a dropped catalog, 3 = an import went through.
  // A pick-limit refusal keeps the preview (and so step 2) in place.
  const step = parsed ? 2 : result && !result.pickLimitBlocked ? 3 : 1;

  // Every pick in the paste (resolved and still-ambiguous alike) under its
  // capper, in first-appearance order.
  type Entry = { p: ParsedPick; idx: number };
  const capperGroups: { name: string; rawNames: string[]; entries: Entry[] }[] = [];
  {
    const byName = new Map<string, (typeof capperGroups)[number]>();
    for (const e of allEntries) {
      const name = resolvedCapperName(e.p.capperName);
      let group = byName.get(name);
      if (!group) {
        group = { name, rawNames: [], entries: [] };
        byName.set(name, group);
        capperGroups.push(group);
      }
      if (!group.rawNames.includes(e.p.capperName)) group.rawNames.push(e.p.capperName);
      group.entries.push(e);
    }
  }

  // Every question is asked in the "Needs your answer" panel above the Import
  // button, and only there - a row in the list just points down to it. An
  // ambiguous name is one question per paste (resolveAmbiguousGroup answers
  // every pick sharing the key); a duplicate / missing total is one per pick.
  const ambiguousGroupByKey = new Map(ambiguousGroups.map((g) => [g.key, g]));
  const duplicateEntries = validEntries.filter((e) => duplicateFlags[e.idx]);
  const totalLineEntries = validEntries.filter((e) => totalLineFlags[e.idx]);
  const pendingDuplicates = duplicateEntries.filter((e) => duplicateChoices[e.idx] === undefined);
  const pendingTotalLines = totalLineEntries.filter((e) => totalLineChoices[e.idx] === undefined);
  const answeredDuplicates = duplicateEntries.filter((e) => duplicateChoices[e.idx] !== undefined);
  const answeredTotalLines = totalLineEntries.filter((e) => totalLineChoices[e.idx] !== undefined);
  const questionCount = ambiguousGroups.length + pendingDuplicates.length + pendingTotalLines.length;
  const answeredCount = answeredDuplicates.length + answeredTotalLines.length;

  function needsReview(e: Entry): boolean {
    if (e.p.ambiguous) return true;
    const dupPending = Boolean(duplicateFlags[e.idx]) && duplicateChoices[e.idx] === undefined;
    const totalPending = Boolean(totalLineFlags[e.idx]) && totalLineChoices[e.idx] === undefined;
    const farFuturePending = isFarFutureFlagged(e) && farFutureChoices[e.idx] === undefined;
    return dupPending || totalPending || farFuturePending;
  }
  const readyCount = includedPicks.length + readyMlps.length + slipParlays.length;
  const reviewCount = allEntries.filter(needsReview).length + noCapperLines.length;
  const dupCheckStatus = duplicateCheckStatus(dupChecksPending, dupCheckFailed);
  const canImport =
    !(includedPicks.length === 0 && skippedDuplicateEntries.length === 0 && readyMlps.length === 0 && slipParlays.length === 0 && openQuestions.length === 0) &&
    !duplicateCheckBlocksImport(dupCheckStatus);
  const allSkipCounts = pendingSkipCounts(reviewStates, ambiguousEntries.length);
  // Open questions headed for Needs review are not counted as "will be skipped" (a far-future one never was).
  const reviewBoundCounted = openQuestions.filter((q) => q.kind !== "FAR_FUTURE_GAME").length;
  const skipCounts = { ...allSkipCounts, unanswered: allSkipCounts.unanswered - reviewBoundCounted };
  const unansweredOutcome = mode === "screenshot" ? "Left unanswered, it goes to Needs review." : "Left unanswered, it\u2019s skipped.";

  function setAllPendingDuplicates(choice: "import" | "skip") {
    setDuplicateChoices((prev) => {
      const next = { ...prev };
      for (const e of pendingDuplicates) next[e.idx] = choice;
      return next;
    });
  }

  function ambiguousReason(group: (typeof ambiguousGroups)[number]): string {
    return ambiguousReasonText(isPlayerAmbiguityKey(group.key), group.options);
  }

  // The preview belongs to the tab it was made from; each tab keeps its own text.
  function switchMode(next: InputMode) {
    if (next === mode) return;
    setMode(next);
    parseSeqRef.current++;
    clearPreview();
  }

  function handleClear() {
    setText("");
    if (mode === "screenshot") setShotClearSignal((v) => v + 1);
    clearPreview();
  }

  function clearPreview() {
    setParsed(null);
    setSlips([]);
    setUnresolvedLines([]);
    setNoCapperLines([]);
    setUnresolvedReasons({});
    setResult(null);
    setImportError(null);
  }

  // A line read as a team's moneyline (fromBareTeamLine) that is really a capper's
  // name: mark it as a header in the pasted text with the '*' escape and parse again,
  // so the picks below it attach to that capper.
  function readBareTeamLineAsHeader(raw: string) {
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.trim() === raw.trim());
    if (at < 0) return;
    lines[at] = "*" + lines[at].trim();
    const next = lines.join("\n");
    setText(next);
    void handleParse(next);
  }

  // One bet slip: the Parlay / Singles choice (Parlay disabled, with the reason, when the parlay import can't take
  // this slip), the total computed from the legs' own odds, and the leg rows - each an ordinary pick row, so every
  // question and match shows exactly as it does for a single.
  function renderSlip(v: (typeof slipViews)[number]) {
    const { key, slip, legIdx, support, choice, totalOdds } = v;
    const legEntries = legIdx.map((i, n) => ({ i, n }));
    const option = (value: SlipChoice, label: string, disabled: boolean) => (
      <label
        className={
          "inline-flex min-h-[44px] items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition " +
          (disabled
            ? "cursor-not-allowed border-border-subtle text-muted-foreground opacity-60"
            : choice === value
              ? "cursor-pointer border-brand-500 bg-brand-50 text-brand-800 dark:bg-brand-500/15 dark:text-brand-200"
              : "cursor-pointer border-border bg-card text-foreground hover:bg-muted")
        }
      >
        <input
          type="radio"
          name={"slip-choice-" + key}
          value={value}
          checked={choice === value}
          disabled={disabled}
          onChange={() => setSlipChoices((prev) => ({ ...prev, [key]: value }))}
          className="h-3.5 w-3.5"
        />
        {label}
      </label>
    );
    const legList = (
      <ul className="mt-2 space-y-1.5">
        {legEntries.map(({ i, n }) =>
          i === null ? (
            <li key={key + "-missing-" + n} className="rounded-lg border border-dashed border-amber-400 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              Leg {n + 1}: <span className="break-words font-mono">{slip.legs[n] ?? "-"}</span> - not matched yet; see &quot;couldn&apos;t read&quot; below.
            </li>
          ) : (
            renderRow({ p: parsed![i], idx: i })
          )
        )}
      </ul>
    );
    // A capper's MLP: one pick, no choice. Its legs are listed under it, each with its own questions.
    if (choice === "mlp") {
      return (
        <div key={key} className="mt-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5" data-slip={key} data-mlp="true">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-sm font-semibold text-foreground">
              MLP · {slip.size} leg{slip.size === 1 ? "" : "s"}
              {slip.units !== null && <span className="ml-1.5 font-normal text-muted-foreground">· {slip.units}u</span>}
            </div>
            <div className="font-mono text-xs text-muted-foreground">
              {totalOdds !== null ? formatOdds(totalOdds) + (slip.odds !== null && slip.odds !== undefined ? "" : " from legs") : "price from legs at import"}
            </div>
          </div>
          {slip.source && <div className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">{slip.source}</div>}
          {!support.ok && <p className="mt-1.5 text-xs text-amber-900 dark:text-amber-200">{support.reason} - not imported.</p>}
          <p className="mt-1 text-[11px] text-muted-foreground">
            Saved as ONE pick at {slip.units ?? 1}u - one bet in the capper&apos;s record, graded from its legs.
          </p>
          {legList}
        </div>
      );
    }
    return (
      <div key={key} className="mt-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5" data-slip={key}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-sm font-semibold text-foreground">
            {slip.size}-leg parlay
            {slip.units !== null && <span className="ml-1.5 font-normal text-muted-foreground">· {slip.units}u</span>}
          </div>
          <div className="font-mono text-xs text-muted-foreground">
            {totalOdds !== null ? formatOdds(totalOdds) + " from legs" : "total from legs when every leg has odds"}
          </div>
        </div>
        {slip.source && <div className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">{slip.source}</div>}
        <div role="radiogroup" aria-label={"How to import this " + slip.size + "-leg parlay"} className="mt-2 flex flex-wrap gap-2">
          {option("parlay", "Import as parlay", !support.ok)}
          {option("singles", "Import legs as singles", false)}
        </div>
        {!support.ok && <p className="mt-1.5 text-xs text-amber-900 dark:text-amber-200">{support.reason}</p>}
        <p className={"mt-1 text-[11px] " + (choice === "held" ? "font-semibold text-amber-900 dark:text-amber-200" : "text-muted-foreground")}>
          {choice === "held"
            ? SLIP_HELD_NOTE
            : choice === "parlay"
              ? "Saved as one parlay at " + (slip.units ?? 1) + "u, each leg at its own line and odds."
              : "Each leg is saved as its own pick at its own odds, 1u each - edit any leg like a single pick."}
        </p>
        {legList}
      </div>
    );
  }

  function renderRow(e: Entry) {
    const { p, idx } = e;
    const isAmbiguous = Boolean(p.ambiguous);
    const ambiguousKey = isAmbiguous ? p.ambiguousKey : undefined;
    const ambiguousGroup = ambiguousKey ? ambiguousGroupByKey.get(ambiguousKey) : undefined;
    const dupFlag = duplicateFlags[idx];
    const dupChoice = duplicateChoices[idx];
    const totalFlag = totalLineFlags[idx];
    const totalChoice = totalLineChoices[idx];
    const review = needsReview(e);
    const skipped = !review && (isPendingOrSkippedDuplicate(idx) || isPendingOrRejectedTotalLine(idx) || isPendingOrSkippedFarFuture(e));
    const farFutureFlag = isFarFutureFlagged(e);
    const farFutureChoice = farFutureChoices[idx];
    const realOdds = enrichedOdds[idx];
    const displayOdds = realOdds ?? p.odds;
    const game = matchedGames[idx];
    const subLine = game
      ? leagueLabel(p.sportName) + " · " + game.awayTeam + " @ " + game.homeTeam + " · " + formatGameTime(game.gameTime)
      : (p.sportName || "League not set") + " · " + betTypeLabel(p.betType) + " · " + p.units + "u";

    return (
      <li
        key={idx}
        className={
          "rounded-lg border px-3 py-2.5 " +
          (review
            ? "border-amber-400 bg-amber-50/60 dark:border-amber-500/60 dark:bg-amber-500/5"
            : "border-border-subtle bg-card")
        }
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className={"break-words text-sm font-medium text-foreground" + (skipped ? " line-through opacity-70" : "")}>
              {isAmbiguous ? p.raw : p.description}
            </div>
            <div className="mt-0.5 break-words text-xs text-muted-foreground">
              {subLine}
              {game?.inProgress && <LiveEntryChip className="ml-1.5" />}
              {recoveredIndices.has(idx) && (
                <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                  matched to live schedule
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <StatusBadge kind={review ? "review" : skipped ? "skipped" : "ready"} />
            {!isAmbiguous && (
              <div className="text-right font-mono text-xs text-foreground">
                {formatOdds(displayOdds)}
                <div className="font-sans text-[11px] text-muted-foreground">
                  {game ? p.units + "u" : null}
                  {game && realOdds !== undefined ? " · " : null}
                  {realOdds !== undefined ? "market price" : null}
                </div>
              </div>
            )}
          </div>
        </div>

        {p.fromBareTeamLine && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-amber-900 dark:text-amber-200">
            <span>Read as moneyline — is this a capper name?</span>
            <button type="button" onClick={() => readBareTeamLineAsHeader(p.raw)} className={promptLinkClass}>
              Use as capper name
            </button>
          </div>
        )}

        {ambiguousKey && ambiguousGroup && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-amber-900 dark:text-amber-200">
            <span>{ambiguousReason(ambiguousGroup)}</span>
            <button type="button" onClick={() => jumpToQuestion(ambiguousQuestionId(ambiguousKey))} className={promptLinkClass}>
              Answer below ↓
            </button>
          </div>
        )}

        {dupFlag && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-amber-900 dark:text-amber-200">
            <span>
              Possible duplicate: {dupFlag.message}
              {dupChoice === "skip" && <span className="font-medium"> Skipped - won&apos;t be imported.</span>}
              {dupChoice === "import" && <span className="font-medium"> Will import despite the duplicate.</span>}
            </span>
            <button
              type="button"
              onClick={() => jumpToQuestion(duplicateQuestionId(idx), dupChoice !== undefined)}
              className={promptLinkClass}
            >
              {dupChoice === undefined ? "Answer below ↓" : "Change below ↓"}
            </button>
          </div>
        )}

        {farFutureFlag && game && (
          <div
            role="status"
            className="mt-1.5 rounded-md border border-amber-400 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/10 dark:text-amber-200"
          >
            <div className="font-medium">{farFutureWarning(game.gameTime, Date.now())}</div>
            <div className="mt-0.5">
              Matched: {game.awayTeam} @ {game.homeTeam}
              {farFutureChoice === "import" && <span className="font-medium"> Will import for this game.</span>}
              {farFutureChoice === "skip" && <span className="font-medium"> Skipped - won&apos;t be imported.</span>}
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3">
              <button type="button" onClick={() => setFarFutureChoices((prev) => ({ ...prev, [idx]: "import" }))} className={promptLinkClass}>
                Yes, this game
              </button>
              <button type="button" onClick={() => setFarFutureChoices((prev) => ({ ...prev, [idx]: "skip" }))} className={promptLinkClass}>
                Skip it
              </button>
            </div>
            <div className="mt-1 text-[11px] opacity-80">Wrong game? Fix the line in the paste above and drop it again.</div>
          </div>
        )}

        {totalFlag && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-amber-900 dark:text-amber-200">
            <span>
              {totalFlag.reason === "missing"
                ? "No number found in this pick's text."
                : "Couldn't read a valid number in this pick's text."}
              {totalChoice === "confirm" && (
                <span className="font-medium"> Will import with {totalFlag.inferredLine} filled in.</span>
              )}
              {totalChoice === "reject" && <span className="font-medium"> Skipped - won&apos;t be imported.</span>}
            </span>
            <button
              type="button"
              onClick={() => jumpToQuestion(totalLineQuestionId(idx), totalChoice !== undefined)}
              className={promptLinkClass}
            >
              {totalChoice === undefined ? "Answer below ↓" : "Change below ↓"}
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <div>
      <ol className="mb-5 flex flex-wrap items-center gap-2" aria-label="Import steps">
        {STEPS.map((label, i) => {
          const n = i + 1;
          const state = n === step ? "active" : n < step ? "done" : "upcoming";
          return (
            <li key={label} className="flex items-center gap-2">
              {i > 0 && (
                <svg viewBox="0 0 24 24" className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              )}
              <span
                aria-current={state === "active" ? "step" : undefined}
                className={
                  "inline-flex items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3.5 text-sm font-medium " +
                  (state === "active"
                    ? "border-brand-600 bg-brand-600 text-white"
                    : state === "done"
                      ? "border-brand-200 bg-brand-50 text-brand-800 dark:border-brand-500/40 dark:bg-brand-500/10 dark:text-brand-200"
                      : "border-border bg-card text-muted-foreground")
                }
              >
                <span
                  className={
                    "flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold " +
                    (state === "active"
                      ? "bg-white text-brand-700"
                      : state === "done"
                        ? "bg-brand-600 text-white"
                        : "bg-muted text-foreground")
                  }
                >
                  {n}
                </span>
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-start gap-5">
        {/* Left: editor */}
        <section aria-labelledby="catalog-editor-title" className={cardClass + " min-w-0 flex-[1_1_420px] p-5"}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="catalog-editor-title" className="text-base font-semibold text-foreground">
                <label htmlFor="catalog-text">{mode === "paste" ? "Paste your catalog" : "Extracted text"}</label>
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {mode === "paste"
                  ? "Capper name on its own line, picks underneath. Blank line between cappers."
                  : "Fix anything that was misread before previewing. Nothing is imported until you say so."}
              </p>
            </div>
            <button
              type="button"
              onClick={handleClear}
              disabled={mode === "paste" && !text && !parsed && !result}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-border px-4 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              Clear
            </button>
          </div>

          <div role="tablist" aria-label="Input method" className="mt-3 flex w-full gap-1 rounded-xl border border-border bg-muted p-1 sm:w-fit">
            {INPUT_MODES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={mode === value}
                onClick={() => switchMode(value)}
                disabled={importing || resolving}
                className={
                  "min-h-[44px] flex-1 rounded-lg px-4 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:flex-none " +
                  (mode === value ? "bg-card text-brand-700 shadow-soft dark:text-brand-200" : "text-muted-foreground hover:text-foreground")
                }
              >
                {label}
              </button>
            ))}
          </div>

          <div className={mode === "screenshot" ? "mt-3" : undefined}>
            <ScreenshotDrop
              active={mode === "screenshot"}
              readsLeft={screenshotReadsLeft}
              clearSignal={shotClearSignal}
              onRead={(blocks) => setShotText((prev) => addBlocksToText(prev, blocks))}
              onBusyChange={setReadingShots}
            />
          </div>

          <div className="mt-3 flex overflow-hidden rounded-lg border border-border bg-card transition focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/30">
            <textarea
              id="catalog-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={EDITOR_ROWS}
              wrap="off"
              spellCheck={false}
              placeholder={
                mode === "paste"
                  ? "Vegas John\nCubs moneyline\nWhite Sox -1.5\n\nHigh Roller Hank\nYankees ML\nDodgers under 8.5"
                  : "The picks read from your screenshots appear here."
              }
              className="block min-w-0 flex-1 resize-y overflow-auto whitespace-pre bg-transparent px-3 py-2 font-mono text-[13px] leading-6 text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
          </div>

          {(parsed || (result && !result.pickLimitBlocked)) && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Catalog summary">
              {parsed && (
                <>
                  <Chip tone="green">{readyCount} ready</Chip>
                  {reviewCount > 0 && <Chip tone="amber">{reviewCount} need review</Chip>}
                </>
              )}
              {!parsed && result && !result.pickLimitBlocked && (
                <>
                  <Chip tone="green">{result.imported} saved</Chip>
                  {result.parlaysImported > 0 && (
                    <Chip tone="green">
                      {result.parlaysImported} parlay{result.parlaysImported === 1 ? "" : "s"} saved
                    </Chip>
                  )}
                  {result.mlpsImported > 0 && (
                    <Chip tone="green">
                      {result.mlpsImported} MLP{result.mlpsImported === 1 ? "" : "s"} saved
                    </Chip>
                  )}
                  {result.totalSkipped > 0 && <Chip tone="amber">{result.totalSkipped} skipped</Chip>}
                  {result.unmatchedMlps.length > 0 && (
                    <Chip tone="amber">
                      {result.unmatchedMlps.length} MLP{result.unmatchedMlps.length === 1 ? "" : "s"} not saved
                    </Chip>
                  )}
                  {result.unmatchedParlays.length > 0 && (
                    <Chip tone="amber">
                      {result.unmatchedParlays.length} parlay{result.unmatchedParlays.length === 1 ? "" : "s"} unmatched
                    </Chip>
                  )}
                </>
              )}
            </ul>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="flex min-w-0 flex-1 basis-56 items-start gap-2 text-[13px] text-muted-foreground">
              <svg
                viewBox="0 0 24 24"
                className="mt-0.5 h-4 w-4 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5" />
                <path d="M12 8h.01" />
              </svg>
              <span>Imported picks appear on the Live tab, grouped under their games.</span>
            </p>
            <button
              type="button"
              onClick={() => handleParse()}
              disabled={!text.trim() || resolving || (mode === "screenshot" && readingShots)}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-sm font-semibold text-white shadow-soft transition hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <LightningIcon />
              {resolving ? "Resolving..." : mode === "paste" ? "Drop Catalog" : "Preview picks"}
            </button>
          </div>
        </section>

        {/* Right: match results + common formats */}
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-5">
          <section ref={resultsRef} aria-labelledby="match-results-title" className={cardClass + " scroll-mt-4 p-5"}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2
                id="match-results-title"
                ref={resultsHeadingRef}
                tabIndex={-1}
                className="rounded text-base font-semibold text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                Match results
              </h2>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {parsed
                  ? readyCount + " ready · " + reviewCount + " need review"
                  : result && !result.pickLimitBlocked
                    ? result.imported + " of " + (result.imported + result.totalSkipped) + " saved · just now"
                    : null}
                {parsed && loadingOdds && <span className="ml-2">Looking up real odds...</span>}
              </p>
            </div>

            {importError && (
              <div role="alert" className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 dark:bg-red-500/10 dark:text-red-300">
                <div className="font-semibold">Import not started</div>
                <p className="mt-1">{importError}</p>
              </div>
            )}

            {result?.pickLimitBlocked && (
              <div role="alert" className="mt-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                <div className="font-semibold">Import paused - Free plan limit reached</div>
                <p className="mt-1">{result.pickLimitBlocked.message}</p>
                <a
                  href="/pricing"
                  className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-amber-700 px-4 text-sm font-medium text-white transition hover:bg-amber-800"
                >
                  Upgrade to Basic for unlimited picks
                </a>
              </div>
            )}

            {!parsed && !result && !importError && (
              <p className="mt-3 rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
                {resolving ? "Matching your catalog..." : "Drop your catalog to see matches here."}
              </p>
            )}

            {parsed && (
              <div className="mt-3 space-y-4">
                {capperGroups.length === 0 && slipViews.length === 0 && noCapperLines.length === 0 && (
                  <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                    No picks found in this paste.
                  </p>
                )}

                {noCapperLines.length > 0 && (
                  <div className="rounded-lg border border-amber-400 bg-amber-50/60 px-3 py-2.5 text-xs text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/5 dark:text-amber-200">
                    <h3 className="text-sm font-semibold">
                      {noCapperLines.length === 1 ? "1 pick has no capper" : noCapperLines.length + " picks have no capper"}
                    </h3>
                    <p className="mt-1">
                      Nothing above {noCapperLines.length === 1 ? "it" : "them"} names who posted{" "}
                      {noCapperLines.length === 1 ? "it" : "them"}, so {noCapperLines.length === 1 ? "it" : "they"} won&apos;t be
                      imported. Add the capper&apos;s name on its own line above {noCapperLines.length === 1 ? "it" : "them"}, then
                      check again.
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {noCapperLines.map((line, i) => (
                        <li key={i} className="break-words font-mono">
                          {line}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {capperGroups.map((group) => {
                  const fuzzy = pendingFuzzySuggestions.filter((s) => group.rawNames.includes(s.name));
                  const matchedFrom = group.rawNames.filter((n) => n !== group.name);
                  const isNew = matchedFrom.length === 0 && !existingLower.includes(group.name.toLowerCase());
                  return (
                    <div key={group.name}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-800 dark:bg-brand-500/15 dark:text-brand-200"
                        >
                          {capperInitials(group.name)}
                        </span>
                        <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">{group.name}</h3>
                        {matchedFrom.map((raw) => (
                          <span
                            key={raw}
                            className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
                          >
                            matched from &quot;{raw}&quot;
                          </span>
                        ))}
                        {isNew && (
                          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                            new
                          </span>
                        )}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {group.entries.length} pick{group.entries.length === 1 ? "" : "s"}
                        </span>
                      </div>

                      {fuzzy.map(({ name, suggestion }) => (
                        <CapperFuzzyPrompt key={"fuzzy-" + name} name={name} suggestion={suggestion}>
                          <button
                            type="button"
                            onClick={() => {
                              // Checked under the NEW choice - the state set
                              // here is not visible until the next render.
                              const nextChoices = { ...capperFuzzyChoices, [name]: suggestion };
                              void recordCapperNameDecisionAction(name, suggestion, "SAME").catch(() => undefined);
                              setCapperFuzzyChoices(nextChoices);
                              checkDuplicatesFor(validEntries.filter((e) => e.p.capperName === name), nextChoices);
                            }}
                            className={promptButtonClass}
                          >
                            Yes, same as {suggestion}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const nextChoices = { ...capperFuzzyChoices, [name]: CONFIRMED_NEW };
                              void recordCapperNameDecisionAction(name, suggestion, "DIFFERENT").catch(() => undefined);
                              setCapperFuzzyChoices(nextChoices);
                              checkDuplicatesFor(validEntries.filter((e) => e.p.capperName === name), nextChoices);
                            }}
                            className={promptButtonClass}
                          >
                            No, &quot;{name}&quot; is a different capper
                          </button>
                        </CapperFuzzyPrompt>
                      ))}

                      {slipViews.filter((v) => group.rawNames.includes(v.slip.capperName)).map(renderSlip)}
                      {group.entries.some((e) => !slipLegIdx.has(e.idx)) && (
                        <ul className="mt-2 space-y-1.5">{group.entries.filter((e) => !slipLegIdx.has(e.idx)).map(renderRow)}</ul>
                      )}
                    </div>
                  );
                })}

                {/* An MLP whose capper has no row above (no leg of it was read): still shown, held, so it never vanishes. */}
                {slipViews.filter((v) => v.slip.mlp && !capperGroups.some((g) => g.rawNames.includes(v.slip.capperName))).map(renderSlip)}

                {unresolvedLines.length > 0 && (
                  <details className="rounded-lg border border-amber-400 bg-amber-50/60 text-xs text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/5 dark:text-amber-200">
                    <summary className={summaryClass}>
                      {unresolvedLines.length} couldn&apos;t read
                    </summary>
                    <div className="px-3 pb-3">
                      <p>
                        {unresolvedLines.length === 1 ? "This line looked like a pick" : "These lines looked like picks"} but
                        couldn&apos;t be matched to a sport or team - not imported and not attributed to any capper. Add{" "}
                        {unresolvedLines.length === 1 ? "it" : "them"} manually:
                      </p>
                      <ul className="mt-1.5 space-y-1">
                        {unresolvedEntries.map((entry, i) => (
                          <li key={i}>
                            <span className="break-words font-mono">{entry.text}</span>
                            {entry.reason && <span className="ml-1 font-semibold">- {entry.reason}</span>}
                          </li>
                        ))}
                      </ul>
                      {unresolvedBreakdown.length > 0 && (
                        <p className="mt-1.5 font-medium">
                          {unresolvedBreakdown.map((b) => b.count + " - " + b.reason).join("; ")}
                        </p>
                      )}
                    </div>
                  </details>
                )}

                <div ref={actionAreaRef} className="scroll-mt-4 space-y-3">
                  {(questionCount > 0 || answeredCount > 0) && (
                    <section
                      aria-labelledby="needs-answer-title"
                      className="rounded-lg border border-amber-400 bg-amber-50/60 p-3 text-xs text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/5 dark:text-amber-200"
                    >
                      <h3 id="needs-answer-title" className="text-sm font-semibold">
                        {questionCount > 0 ? "Needs your answer (" + questionCount + ")" : "All questions answered"}
                      </h3>

                      {ambiguousGroups.length > 0 && (
                        <div className="mt-3">
                          <h4 className={questionGroupTitleClass}>Ambiguous team or player ({ambiguousGroups.length})</h4>
                          <ul className="mt-1.5 space-y-1.5">
                            {ambiguousGroups.map((g) => (
                              <QuestionItem
                                key={g.key}
                                id={ambiguousQuestionId(g.key)}
                                text={g.sampleRaw}
                                meta={
                                  capperSummary(g.cappers) +
                                  (g.count > 1 ? " · " + g.count + " picks" : "") +
                                  " · " +
                                  ambiguousKindText(isPlayerAmbiguityKey(g.key), g.options)
                                }
                              >
                                <ChoiceRow>
                                  {g.options.map((opt) => (
                                    <ChoiceButton key={opt.label} onClick={() => resolveAmbiguousGroup(g.key, opt)}>
                                      {opt.label}
                                    </ChoiceButton>
                                  ))}
                                </ChoiceRow>
                                <div className="mt-1 text-amber-800 dark:text-amber-300">
                                  {g.count > 1
                                    ? isPlayerAmbiguityKey(g.key)
                                      ? "Answering once resolves all " + g.count + " picks with this name in this paste."
                                      : "Answering once resolves all " + g.count + " " + g.key + " picks in this paste."
                                    : isPlayerAmbiguityKey(g.key)
                                      ? g.options.some((o) => o.typedName)
                                        ? "Or fix the spelling in the text, then drop again."
                                        : "Or edit the text to add the first name, then drop again."
                                      : "Or edit the text to specify the city, then drop again."}{" "}
                                  {mode === "screenshot" ? unansweredOutcome : "Left unanswered, it won\u2019t be imported."}
                                </div>
                              </QuestionItem>
                            ))}
                          </ul>
                        </div>
                      )}

                      {pendingDuplicates.length > 0 && (
                        <div className="mt-3">
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                            <h4 className={questionGroupTitleClass}>Possible duplicates ({pendingDuplicates.length})</h4>
                            {pendingDuplicates.length > 1 && (
                              <div className="flex flex-wrap gap-1.5">
                                <button type="button" onClick={() => setAllPendingDuplicates("skip")} className={promptButtonClass}>
                                  Skip all duplicates
                                </button>
                                <button type="button" onClick={() => setAllPendingDuplicates("import")} className={promptButtonClass}>
                                  Import all
                                </button>
                              </div>
                            )}
                          </div>
                          <ul className="mt-1.5 space-y-1.5">
                            {pendingDuplicates.map(({ p, idx }) => (
                              <QuestionItem
                                key={idx}
                                id={duplicateQuestionId(idx)}
                                text={p.description}
                                meta={resolvedCapperName(p.capperName) + " · " + leagueLabel(p.sportName) + " · " + duplicateFlags[idx].message}
                              >
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setDuplicateChoices((prev) => ({ ...prev, [idx]: "skip" }))}
                                    className={promptButtonClass}
                                  >
                                    Skip
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDuplicateChoices((prev) => ({ ...prev, [idx]: "import" }))}
                                    className={promptButtonClass}
                                  >
                                    Import anyway
                                  </button>
                                  <span className="text-amber-800 dark:text-amber-300">Left unanswered, it&apos;s skipped.</span>
                                </div>
                              </QuestionItem>
                            ))}
                          </ul>
                        </div>
                      )}

                      {pendingTotalLines.length > 0 && (
                        <div className="mt-3">
                          <h4 className={questionGroupTitleClass}>Missing total number ({pendingTotalLines.length})</h4>
                          <ul className="mt-1.5 space-y-1.5">
                            {pendingTotalLines.map(({ p, idx }) => {
                              const flag = totalLineFlags[idx];
                              return (
                                <QuestionItem
                                  key={idx}
                                  id={totalLineQuestionId(idx)}
                                  text={p.description}
                                  meta={resolvedCapperName(p.capperName) + " · " + leagueLabel(p.sportName)}
                                >
                                  <TotalLineExplainer reason={flag.reason} inferredLine={flag.inferredLine} />
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setTotalLineChoices((prev) => ({ ...prev, [idx]: "confirm" }))}
                                      className={promptButtonClass}
                                    >
                                      Use {flag.inferredLine}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setTotalLineChoices((prev) => ({ ...prev, [idx]: "reject" }))}
                                      className={promptButtonClass}
                                    >
                                      Skip this pick
                                    </button>
                                    <span className="text-amber-800 dark:text-amber-300">{unansweredOutcome}</span>
                                  </div>
                                </QuestionItem>
                              );
                            })}
                          </ul>
                        </div>
                      )}

                      {answeredCount > 0 && (
                        <div className={questionCount > 0 ? "mt-3" : "mt-1"}>
                          <button
                            type="button"
                            aria-expanded={answeredOpen}
                            aria-controls="answered-questions"
                            onClick={() => setAnsweredOpen((open) => !open)}
                            className={promptLinkClass}
                          >
                            {answeredOpen ? "Hide" : "Show"} answered ({answeredCount})
                          </button>
                          {answeredOpen && (
                            <ul id="answered-questions" className="space-y-1.5">
                              {answeredDuplicates.map(({ p, idx }) => {
                                const willImport = duplicateChoices[idx] === "import";
                                return (
                                  <QuestionItem
                                    key={"dup-" + idx}
                                    id={duplicateQuestionId(idx)}
                                    text={p.description}
                                    meta={resolvedCapperName(p.capperName) + " · " + leagueLabel(p.sportName)}
                                  >
                                    <div className="flex flex-wrap items-center gap-x-2">
                                      <span className="font-medium">
                                        {willImport ? "Will import despite the duplicate." : "Skipped - won't be imported."}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setDuplicateChoices((prev) => ({ ...prev, [idx]: willImport ? "skip" : "import" }))
                                        }
                                        className={promptLinkClass}
                                      >
                                        {willImport ? "Skip instead" : "Import anyway"}
                                      </button>
                                    </div>
                                  </QuestionItem>
                                );
                              })}
                              {answeredTotalLines.map(({ p, idx }) => {
                                const line = totalLineFlags[idx].inferredLine;
                                const confirmed = totalLineChoices[idx] === "confirm";
                                return (
                                  <QuestionItem
                                    key={"total-" + idx}
                                    id={totalLineQuestionId(idx)}
                                    text={p.description}
                                    meta={resolvedCapperName(p.capperName) + " · " + leagueLabel(p.sportName)}
                                  >
                                    <div className="flex flex-wrap items-center gap-x-2">
                                      <span className="font-medium">
                                        {confirmed ? "Will import with " + line + " filled in." : "Skipped - won't be imported."}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setTotalLineChoices((prev) => ({ ...prev, [idx]: confirmed ? "reject" : "confirm" }))
                                        }
                                        className={promptLinkClass}
                                      >
                                        {confirmed ? "Skip instead" : "Use " + line + " instead"}
                                      </button>
                                    </div>
                                  </QuestionItem>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      )}
                    </section>
                  )}

                  {dupCheckStatus === "failed" && (
                    <div role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-500/10 dark:text-red-400">
                      {DUPLICATE_CHECK_FAILED_MESSAGE}
                      <button type="button" onClick={retryDuplicateCheck} className="ml-2 font-medium underline underline-offset-2">
                        Retry duplicate check
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleImport}
                    disabled={importing || !canImport}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full bg-brand-600 px-5 py-2 text-center text-sm font-semibold text-white shadow-soft transition hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {importing
                      ? "Importing..."
                      : dupCheckStatus === "checking"
                      ? "Checking for duplicates…"
                      : openQuestions.length > 0 && includedPicks.length === 0 && readyMlps.length === 0
                      ? "Send " + openQuestions.length + " to Needs review"
                      : importActionLabel(
                          importButtonLabel(includedPicks.length, 0) +
                            (readyMlps.length > 0 ? " + " + readyMlps.length + " MLP" + (readyMlps.length === 1 ? "" : "s") : ""),
                          skipCounts
                        ) + (openQuestions.length > 0 ? " · " + openQuestions.length + " to Needs review" : "")}
                  </button>
                </div>
              </div>
            )}

            {result && !result.pickLimitBlocked && (
              <div className="mt-3 space-y-2">
                <div className="rounded-lg bg-emerald-50 px-3 py-3 text-sm text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">
                  <p>
                    Imported {result.imported} pick{result.imported === 1 ? "" : "s"}
                    {result.parlaysImported > 0 &&
                      " and " + result.parlaysImported + " parlay" + (result.parlaysImported === 1 ? "" : "s")}
                    .{result.totalSkipped > 0 && " " + result.totalSkipped + " skipped."}
                  </p>
                  <a
                    href="/live"
                    className="mt-2.5 inline-flex min-h-[44px] w-full items-center justify-center rounded-full bg-brand-600 px-6 text-sm font-semibold text-white shadow-soft transition hover:bg-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 sm:w-auto"
                  >
                    View on the Live tab
                  </a>
                </div>

                {(result.errors.length > 0 || result.parlayErrors.length > 0) && (
                  <ul role="alert" className="list-disc rounded-lg bg-red-50 py-2.5 pl-8 pr-3 text-xs text-red-800 dark:bg-red-500/10 dark:text-red-300">
                    {[...result.errors, ...result.parlayErrors].map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                )}

                {result.reviewFailed && (
                  <p role="alert" className="rounded-lg bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:bg-red-500/10 dark:text-red-300">
                    The unanswered picks couldn&apos;t be sent to Needs review, so they were not saved. Your text is still in the box: preview it again to
                    retry. Picks already imported will show as duplicates.
                  </p>
                )}
                <ResultGroup
                  items={result.sentToReview}
                  title={(n) => n + " sent to Needs review"}
                  note="Not imported yet: answer them in Needs review at the top of this page."
                />
                <ResultGroup
                  items={result.unmatchedGames}
                  title={(n) => n + " couldn't match to today's schedule"}
                  note="They were NOT imported. Double-check the matchup and add them manually."
                />
                <ResultGroup
                  items={result.doubleheaderBothFinal}
                  title={(n) => n + " doubleheader pick" + (n === 1 ? "" : "s") + " - both games final"}
                  note="Both games were already final, so there was nothing left to match. Add manually."
                />
                <ResultGroup
                  items={result.skippedDuplicates}
                  title={(n) => n + " skipped as a possible duplicate"}
                  note="They were NOT imported (either you chose Skip, or the prompt was left unanswered)."
                />
                <ResultGroup
                  items={result.serverDuplicates}
                  title={(n) => n + " refused as already logged"}
                  note="They were NOT imported: the same capper already has the same bet on the same game. Paste them again and choose Import anyway if you really want a second copy."
                />
                <ResultGroup
                  items={result.skippedFarFuture}
                  title={(n) => n + " skipped for a game days away"}
                  note="They were NOT imported (the game-days-away warning was left unanswered or you chose Skip)."
                />
                <ResultGroup
                  items={result.farFutureHeld}
                  title={(n) => n + " held for a game days away"}
                  note="They were NOT imported: each matched a game days from now. Paste them again and confirm the game if it is right."
                />
                <ResultGroup
                  items={result.leagueHeld}
                  title={(n) => n + " held: league unclear"}
                  note="They were NOT imported: the team plays in two leagues and the line did not settle which game it is on. Paste them again without the league code and answer the team question."
                />
                {result.enteredLive.length > 0 && (
                  <details className="rounded-lg border border-border-subtle bg-card text-xs text-foreground">
                    <summary className={summaryClass}>
                      {result.enteredLive.length} entered while the game was live <LiveEntryChip className="ml-1.5" />
                    </summary>
                    <div className="px-3 pb-3">
                      <p className="text-muted-foreground">Matched to the game in progress; a line with no odds of its own was priced from the last pre-game odds.</p>
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                        {result.enteredLive.map((item, i) => (
                          <li key={i} className="break-words">
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </details>
                )}
                <ResultGroup
                  items={result.skippedAmbiguous}
                  title={(n) => n + " skipped with an ambiguous team or player name"}
                  note={'They were NOT imported (the "which one?" prompt was left unanswered).'}
                />
                <ResultGroup
                  items={result.skippedTotalLinePending}
                  title={(n) => n + " skipped missing a total number"}
                  note="They were NOT imported (the suggested market line was left unconfirmed or rejected)."
                />
                <ResultGroup
                  items={result.skippedUnresolvedLines}
                  title={(n) => n + " couldn't read"}
                  note="Couldn't be matched to a sport or team - not imported and not attributed to any capper."
                  mono
                />
                <ResultGroup
                  items={result.skippedNoCapper}
                  title={(n) => n + " skipped with no capper"}
                  note="Nothing above them named a capper. Add the capper's name on its own line above them and import them again."
                  mono
                />
                <ResultGroup
                  items={result.unmatchedParlays}
                  title={(n) => n + " parlay" + (n === 1 ? "" : "s") + " couldn't match"}
                  note="One or both legs couldn't be resolved to today's schedule/odds. They were NOT imported."
                />
                <ResultGroup
                  items={result.heldSlips}
                  title={(n) => n + " parlay" + (n === 1 ? "" : "s") + " held: a leg couldn't be read"}
                  note="Nothing of them was imported, not even the readable legs: saving part of a parlay would change the bet. Fix the leg and import again, or choose Import legs as singles."
                />
                <ResultGroup
                  items={result.unmatchedMlps}
                  title={(n) => n + " MLP" + (n === 1 ? "" : "s") + " not saved"}
                  note="An MLP is saved only as one pick with every leg matched to a game. None of these legs were imported as single picks."
                />
              </div>
            )}
          </section>

          <CommonFormatsCard />
        </div>
      </div>
    </div>
  );
}

type InputMode = "paste" | "screenshot";
const INPUT_MODES: [InputMode, string][] = [
  ["paste", "Paste text"],
  ["screenshot", "Screenshot"],
];

const STEPS = ["Add picks", "Review matches", "Live on the board"];
const EDITOR_ROWS = 12;

const cardClass = "rounded-card border border-border bg-card shadow-soft";

const summaryClass = "flex min-h-[44px] cursor-pointer items-center px-3 text-sm font-semibold";

function formatGameTime(iso: string): string {
  return (
    new Date(iso).toLocaleString("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }) + " ET"
  );
}

// Jumps instead of gliding for anyone who asked for reduced motion.
function scrollToElement(el: HTMLElement | null, block: ScrollLogicalPosition) {
  if (!el) return;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block });
}

// DOM ids of the questions in the "Needs your answer" panel - what a row's
// "Answer below" link scrolls to.
const ambiguousQuestionId = (key: string) => "review-q-ambiguous-" + key.replace(/[^a-z0-9]+/gi, "-");
const duplicateQuestionId = (idx: number) => "review-q-duplicate-" + idx;
const totalLineQuestionId = (idx: number) => "review-q-total-" + idx;

// "Vegas John" / "Vegas John + 2 more cappers".
function capperSummary(cappers: string[]): string {
  if (cappers.length <= 1) return cappers[0] ?? "";
  return cappers[0] + " + " + (cappers.length - 1) + " more capper" + (cappers.length === 2 ? "" : "s");
}

function StatusBadge({ kind }: { kind: "ready" | "review" | "skipped" }) {
  const styles = {
    ready: "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
    review: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
    skipped: "border border-border bg-card text-muted-foreground",
  }[kind];
  return (
    <span className={"rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide " + styles}>{kind}</span>
  );
}

function Chip({ tone, children }: { tone: "green" | "amber"; children: ReactNode }) {
  return (
    <li
      className={
        "rounded-full px-2.5 py-1 text-xs font-semibold " +
        (tone === "green"
          ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300")
      }
    >
      {children}
    </li>
  );
}

// One collapsed "N <why it wasn't imported>" group in the post-import summary.
function ResultGroup({
  items,
  title,
  note,
  mono = false,
}: {
  items: string[];
  title: (count: number) => string;
  note: string;
  mono?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <details className="rounded-lg border border-amber-400 bg-amber-50/60 text-xs text-amber-900 dark:border-amber-500/60 dark:bg-amber-500/5 dark:text-amber-200">
      <summary className={summaryClass}>{title(items.length)}</summary>
      <div className="px-3 pb-3">
        <p>{note}</p>
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
          {items.map((item, i) => (
            <li key={i} className={"break-words" + (mono ? " font-mono" : "")}>
              {item}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
