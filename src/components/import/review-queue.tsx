"use client";

import { leagueLabel } from "@/lib/league-label";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  dismissReviewItemAction,
  ensureGameChoicesAction,
  resolveCapperReviewItemsAction,
  resolveReviewItemAction,
  resolveReviewItemOnGameAction,
  searchReviewGamesAction,
} from "@/server/actions/ingest-review";
import type { ReviewCard, ReviewCardChoice } from "@/server/data/ingest-review-queue";
import type { ReviewSearchGame } from "@/server/data/ingest-review";
import { playerLineIsNearMiss } from "@/lib/ingest-review-options";
import { candidateLabel, gameChipDay, gameChipOpponent, gameChipStatus, gameIssueText } from "@/lib/review-card-labels";
import { playerQuestionShort } from "@/components/import/review-question-ui";
import { groupCapperQuestionCards, NEW_CAPPER_CHOICE_ID, USE_SUGGESTION_CHOICE_ID, type CapperGroupChoiceId, type CapperOnlyQuestion } from "@/lib/review-new-capper-groups";

// "Needs review" on the Catalog Import page: the picks the unattended Telegram ingest and bot API tokens parked
// instead of guessing, and the ones left unanswered on a screenshot import - as compact inbox rows (2026-12-02):
//   left   - the pick, its league, "capper · received time", and one amber line saying what is wrong
//   middle - "LOG TO": one chip per answer; a game question shows the team's games (best match first, highlighted)
//            plus "Other game…" (an inline search). One click logs the pick and removes the row.
//   right  - dismiss (X)
// A capper question asked by two or more waiting picks gets one row (2026-12-26, lib/review-new-capper-groups.ts):
// a new name ("Create capper") or a near-miss name ("same as X?" - Use existing / New capper). The row names the
// posted capper, its chips each log every pick in one request, and the picks are listed under it, each with its own
// X. A pick that asks something else (which player, which game) keeps its own row.
// Times are the viewer's own, so they appear after mount. Renders nothing when there is nothing pending and nothing
// just answered. Answering refreshes the layout so the sidebar badge (same pending count) follows.

type Answer = { ok: true; pickLabel?: string } | { ok: false; message: string };

// The distinct answers behind a team / player question (a near-miss capper name multiplies each into " - as X"
// variants, which are one answer to the reader).
function baseOptions(card: ReviewCard) {
  const seen = new Set<string>();
  const out: { label: string; playerName?: string; typedName?: string; nearMiss?: boolean }[] = [];
  for (const c of card.choices) {
    const label = c.label.split(" - as ")[0];
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({ label, playerName: c.playerName ?? label.split(" — ")[0], ...(c.typedName ? { typedName: c.typedName } : {}) });
  }
  if (card.questionType === "PLAYER_AMBIGUITY" && !out.some((o) => o.typedName)) {
    const near = playerLineIsNearMiss(card.lineText, out.map((o) => o.playerName ?? ""));
    return out.map((o) => ({ ...o, nearMiss: near }));
  }
  return out;
}

// The amber line for every question that is not a game choice.
function issueText(card: ReviewCard): string {
  switch (card.questionType) {
    case "AMBIGUOUS_TEAM":
      return "Which team?";
    case "PLAYER_AMBIGUITY":
      return playerQuestionShort(baseOptions(card)) + " - which one?";
    case "MISSING_TOTAL_LINE": {
      const first = card.choices[0];
      return first?.lineReason === "garbled" ? "Couldn't read the total's number" : "No total line in the pick";
    }
    case "CAPPER_FUZZY": {
      const suggestion = card.choices.find((c) => c.id === "use-suggestion")?.capperName;
      return suggestion ? `New capper name - same as "${suggestion}"?` : "New capper name";
    }
    default:
      return "Which game?";
  }
}

const CHIP =
  "inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3 text-left text-[13px] font-medium text-foreground transition disabled:cursor-not-allowed disabled:opacity-50";
const PLAIN_CHIP = CHIP + " border-[#E2E6EE] bg-white hover:border-[#C9D0DD] hover:bg-[#F7F9FC] dark:border-white/10 dark:bg-white/[0.04] dark:hover:bg-white/[0.08]";
const BEST_CHIP = CHIP + " border-2 border-blue-500 bg-blue-50 hover:bg-blue-100 dark:border-blue-400 dark:bg-blue-500/15 dark:hover:bg-blue-500/25";
const PILL = "rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold uppercase leading-none tracking-[0.04em]";

function StatusPill({ status, text }: { status: "preview" | "live" | "final"; text: string }) {
  if (!text) return null;
  const tone =
    status === "final"
      ? "bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200"
      : status === "live"
        ? "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
        : "bg-slate-100 text-slate-600 dark:bg-white/[0.06] dark:text-slate-300";
  return <span className={PILL + " " + tone}>{text}</span>;
}

export function ReviewQueue({ initialCards }: { initialCards: ReviewCard[] }) {
  const router = useRouter();
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const cards = initialCards.filter((c) => !answered.has(c.id));
  const [confirmations, setConfirmations] = useState<{ key: string; text: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  // false on the server and the first client render, so both print the same text; then the viewer's clock and zone.
  const [local, setLocal] = useState(false);
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    setLocal(true);
    setNowMs(Date.now());
  }, []);

  // Game rows held before the chips existed: built once on the server, then re-read.
  const asked = useRef(false);
  const legacyIds = cards.filter((c) => c.questionType === "FAR_FUTURE_GAME" && !c.gameInfo).map((c) => c.id);
  useEffect(() => {
    if (asked.current || legacyIds.length === 0) return;
    asked.current = true;
    ensureGameChoicesAction(legacyIds)
      .then((r) => {
        if (r.filled > 0) startTransition(() => router.refresh());
      })
      .catch(() => undefined);
  }, [legacyIds, router]);

  if (cards.length === 0 && confirmations.length === 0) return null;

  async function answer(card: ReviewCard, run: () => Promise<Answer>, doneText: (pickLabel?: string) => string) {
    if (busy) return;
    setBusy(card.id);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[card.id];
      return next;
    });
    try {
      const res = await run();
      if (res.ok) {
        setAnswered((prev) => new Set(prev).add(card.id));
        setConfirmations((prev) => [...prev, { key: card.id, text: doneText(res.pickLabel) }]);
        startTransition(() => router.refresh());
      } else {
        setErrors((prev) => ({ ...prev, [card.id]: res.message }));
      }
    } catch {
      setErrors((prev) => ({ ...prev, [card.id]: "Something went wrong. Try again." }));
    } finally {
      setBusy(null);
    }
  }

  async function answerCapperGroup(group: { key: string; question: CapperOnlyQuestion; cards: ReviewCard[] }, choiceId: CapperGroupChoiceId) {
    if (busy) return;
    const errKey = "group:" + group.key;
    setBusy(errKey);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[errKey];
      for (const c of group.cards) delete next[c.id];
      return next;
    });
    try {
      const res = await resolveCapperReviewItemsAction(
        group.cards.map((c) => c.id),
        choiceId
      );
      if (!res.ok) {
        setErrors((prev) => ({ ...prev, [errKey]: res.message }));
        return;
      }
      if (res.logged.length > 0) {
        const lineOf = new Map(group.cards.map((c) => [c.id, c.lineText]));
        const labels = res.logged.map((l) => l.pickLabel ?? lineOf.get(l.itemId) ?? "");
        const n = res.logged.length;
        setAnswered((prev) => {
          const next = new Set(prev);
          for (const l of res.logged) next.add(l.itemId);
          return next;
        });
        setConfirmations((prev) => [
          ...prev,
          {
            key: res.logged[0].itemId,
            text:
              (choiceId === USE_SUGGESTION_CHOICE_ID ? "Logged " + n + (n === 1 ? " pick" : " picks") + " for " + res.capperName : "Created " + res.capperName + " and logged " + n + (n === 1 ? " pick" : " picks")) +
              ": " +
              labels.join("; ") +
              ".",
          },
        ]);
        startTransition(() => router.refresh());
      }
      if (res.failed.length > 0) {
        setErrors((prev) => {
          const next = { ...prev };
          for (const f of res.failed) next[f.itemId] = f.message;
          return next;
        });
      }
    } catch {
      setErrors((prev) => ({ ...prev, [errKey]: "Something went wrong. Try again." }));
    } finally {
      setBusy(null);
    }
  }

  const logChoice = (card: ReviewCard, c: ReviewCardChoice, label: string) =>
    answer(
      card,
      () => resolveReviewItemAction(card.id, c.id),
      (pick) => "Logged " + (pick ?? label) + " for " + (c.capperName ?? card.capperName) + "."
    );

  return (
    <section aria-labelledby="needs-review-title" className="mb-5 rounded-[20px] border border-[#E6E9F0] bg-white dark:border-border dark:bg-card">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[#EEF0F5] px-5 py-3.5 dark:border-white/10">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
          <h2 id="needs-review-title" className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            Needs review
          </h2>
          <span className="text-[13px] text-muted-foreground">
            {cards.length > 0 ? cards.length + (cards.length === 1 ? " pick waiting for an answer" : " picks waiting for an answer") : "All caught up"}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">Telegram · bots · screenshots</span>
      </header>

      <div aria-live="polite">
        {confirmations.map((c) => (
          <p key={c.key} className="border-b border-[#EEF0F5] px-5 py-2 text-[13px] text-emerald-700 dark:border-white/10 dark:text-emerald-300">
            {c.text}
          </p>
        ))}
      </div>

      <ul className="divide-y divide-[#EEF0F5] dark:divide-white/10">
        {groupCapperQuestionCards(cards).map((entry) => {
          if (entry.kind === "capperGroup") {
            return (
              <CapperGroupRow
                key={"group:" + entry.key}
                group={entry}
                local={local}
                disabled={busy !== null}
                error={errors["group:" + entry.key]}
                pickErrors={errors}
                onAnswer={(choiceId) => answerCapperGroup(entry, choiceId)}
                onDismiss={(card) => answer(card, () => dismissReviewItemAction(card.id), () => "Dismissed: " + card.lineText)}
              />
            );
          }
          const card = entry.card;
          return (
          <ReviewRow
            key={card.id}
            card={card}
            local={local}
            nowMs={nowMs}
            disabled={busy !== null}
            error={errors[card.id]}
            onChoice={(c, label) => logChoice(card, c, label)}
            onOtherGame={(g, side) =>
              answer(
                card,
                () => resolveReviewItemOnGameAction(card.id, g.sportName, g.game.id, side),
                (pick) => "Logged " + (pick ?? card.lineText) + " for " + card.capperName + "."
              )
            }
            onDismiss={() => answer(card, () => dismissReviewItemAction(card.id), () => "Dismissed: " + card.lineText)}
          />
          );
        })}
      </ul>
    </section>
  );
}

function receivedLine(card: ReviewCard, local: boolean): string {
  const source = card.source.type === "TELEGRAM" ? "Telegram" : card.source.type === "SCREENSHOT" ? "Screenshot" : (card.source.tokenName ?? "API token");
  const time = local ? new Date(card.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
  return [card.capperName, time || source].join(" · ");
}

function DismissButton({ disabled, onClick, label = "Dismiss pick" }: { disabled: boolean; onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E2E6EE] text-muted-foreground transition hover:bg-[#F7F9FC] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/[0.06]"
    >
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 stroke-current stroke-[2.2]" fill="none" strokeLinecap="round">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}

// One row for every waiting pick that asks the same capper question: who, the answer chips (each logs all of them),
// then each pick with its X.
function CapperGroupRow({
  group,
  local,
  disabled,
  error,
  pickErrors,
  onAnswer,
  onDismiss,
}: {
  group: { key: string; question: CapperOnlyQuestion; cards: ReviewCard[] };
  local: boolean;
  disabled: boolean;
  error?: string;
  pickErrors: Record<string, string>;
  onAnswer: (choiceId: CapperGroupChoiceId) => void;
  onDismiss: (card: ReviewCard) => void;
}) {
  const n = group.cards.length;
  const q = group.question;
  const answers: { id: CapperGroupChoiceId; label: string }[] =
    q.kind === "new"
      ? [{ id: NEW_CAPPER_CHOICE_ID, label: 'Create capper "' + q.typed + '"' }]
      : [
          { id: USE_SUGGESTION_CHOICE_ID, label: 'Use existing capper "' + q.suggestion + '"' },
          { id: NEW_CAPPER_CHOICE_ID, label: 'New capper "' + q.typed + '"' },
        ];
  return (
    <li id={"review-group-" + group.key} tabIndex={-1} className="px-5 py-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
      <div className="grid grid-cols-1 gap-y-2.5 md:grid-cols-[260px_minmax(0,1fr)] md:gap-x-5">
        {/* LEFT: the capper */}
        <div className="min-w-0">
          <div className="break-words text-[14px] font-semibold text-foreground">{q.typed}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{n} picks waiting</div>
          <div className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
            {q.kind === "new" ? "New capper name" : 'New capper name - same as "' + q.suggestion + '"?'}
          </div>
        </div>

        {/* MIDDLE: one answer for every pick */}
        <div className="min-w-0">
          <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Log to</div>
          <div className="flex flex-wrap gap-2">
            {answers.map((a) => (
              <button key={a.id} type="button" disabled={disabled} onClick={() => onAnswer(a.id)} className={PLAIN_CHIP} aria-label={a.label + " and log all " + n + " picks"}>
                {a.label}
              </button>
            ))}
          </div>
          <div className="mt-1.5 text-xs text-muted-foreground">{answers.length > 1 ? "Either answer logs" : "Logs"} all {n} picks below.</div>
          {error && (
            <div role="alert" className="mt-1.5 text-xs font-medium text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
        </div>
      </div>

      {/* The picks it logs, each dismissable on its own */}
      <div role="list" className="mt-3 divide-y divide-[#EEF0F5] rounded-xl border border-[#EEF0F5] dark:divide-white/10 dark:border-white/10">
        {group.cards.map((card) => {
          const time = local ? new Date(card.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "";
          return (
            <div role="listitem" key={card.id} id={"review-item-" + card.id} className="flex items-center justify-between gap-3 py-1.5 pl-3 pr-1.5">
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="break-words text-[13px] font-semibold text-foreground">{card.lineText}</span>
                  {card.league && (
                    <span className="shrink-0 rounded-md border border-[#E2E6EE] px-1.5 py-0.5 text-[10.5px] font-semibold uppercase leading-none tracking-[0.05em] text-muted-foreground dark:border-white/10">
                      {leagueLabel(card.league)}
                    </span>
                  )}
                </div>
                {time && <div className="mt-0.5 text-xs text-muted-foreground">{time}</div>}
                {pickErrors[card.id] && (
                  <div role="alert" className="mt-0.5 text-xs font-medium text-red-700 dark:text-red-300">
                    {pickErrors[card.id]}
                  </div>
                )}
              </div>
              <DismissButton disabled={disabled} onClick={() => onDismiss(card)} />
            </div>
          );
        })}
      </div>
    </li>
  );
}

function ReviewRow({
  card,
  local,
  nowMs,
  disabled,
  error,
  onChoice,
  onOtherGame,
  onDismiss,
}: {
  card: ReviewCard;
  local: boolean;
  nowMs: number;
  disabled: boolean;
  error?: string;
  onChoice: (c: ReviewCardChoice, label: string) => void;
  onOtherGame: (g: ReviewSearchGame, side: "HOME" | "AWAY" | null) => void;
  onDismiss: () => void;
}) {
  const info = card.gameInfo ?? null;
  const issue = info ? gameIssueText(info, local, nowMs) : issueText(card);
  const notes = info?.notes ?? [];
  const unmatched = card.choices.find((c) => !c.playable && c.unmatched)?.unmatched;

  return (
    <li
      id={"review-item-" + card.id}
      tabIndex={-1}
      className="grid grid-cols-[minmax(0,1fr)_44px] gap-x-3 gap-y-2.5 px-5 py-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 md:grid-cols-[260px_minmax(0,1fr)_44px] md:gap-x-5"
    >
      {/* LEFT: the pick */}
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="break-words text-[14px] font-semibold text-foreground">{card.lineText}</span>
          {card.league && (
            <span className="shrink-0 rounded-md border border-[#E2E6EE] px-1.5 py-0.5 text-[10.5px] font-semibold uppercase leading-none tracking-[0.05em] text-muted-foreground dark:border-white/10">
              {leagueLabel(card.league)}
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground">{receivedLine(card, local)}</div>
        <div className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">{issue}</div>
        {notes.map((n) => (
          <div key={n} className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
            {n}
          </div>
        ))}
      </div>

      {/* RIGHT (top-right on a phone): dismiss */}
      <button
        type="button"
        aria-label="Dismiss pick"
        disabled={disabled}
        onClick={onDismiss}
        className="col-start-2 row-start-1 flex h-11 w-11 items-center justify-center rounded-xl border border-[#E2E6EE] text-muted-foreground transition hover:bg-[#F7F9FC] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 md:col-start-3 dark:border-white/10 dark:hover:bg-white/[0.06]"
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 stroke-current stroke-[2.2]" fill="none" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>

      {/* MIDDLE (own line on a phone): where to log it */}
      <div className="col-span-2 row-start-2 min-w-0 md:col-span-1 md:col-start-2 md:row-start-1">
        <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">Log to</div>
        <div className="flex flex-wrap gap-2">
          {info ? (
            <GameChips card={card} info={info} local={local} nowMs={nowMs} disabled={disabled} onChoice={onChoice} onOtherGame={onOtherGame} />
          ) : (
            card.choices.map((c, k) => {
              const label = card.questionType === "AMBIGUOUS_TEAM" ? candidateLabel(c.label, c.game, local) : c.label;
              return (
                <button key={c.id} type="button" disabled={disabled || !c.playable} onClick={() => onChoice(c, label)} className={k === 0 && card.questionType !== "CAPPER_FUZZY" ? BEST_CHIP : PLAIN_CHIP}>
                  {label}
                </button>
              );
            })
          )}
        </div>
        {unmatched && <div className="mt-1.5 text-xs text-muted-foreground">Some answers are unavailable: {unmatched}</div>}
        {error && (
          <div role="alert" className="mt-1.5 text-xs font-medium text-red-700 dark:text-red-300">
            {error}
          </div>
        )}
      </div>
    </li>
  );
}

function GameChips({
  card,
  info,
  local,
  nowMs,
  disabled,
  onChoice,
  onOtherGame,
}: {
  card: ReviewCard;
  info: NonNullable<ReviewCard["gameInfo"]>;
  local: boolean;
  nowMs: number;
  disabled: boolean;
  onChoice: (c: ReviewCardChoice, label: string) => void;
  onOtherGame: (g: ReviewSearchGame, side: "HOME" | "AWAY" | null) => void;
}) {
  const [searching, setSearching] = useState(false);
  return (
    <>
      {info.candidates.map((g) => {
        const choice = card.choices.find((c) => c.id === "game:" + g.id);
        if (!choice) return null;
        const day = gameChipDay(g.commenceTime, local, nowMs);
        const text = (day ? day + " · " : "") + gameChipOpponent(g);
        return (
          <button
            key={g.id}
            type="button"
            disabled={disabled || !choice.playable}
            onClick={() => onChoice(choice, text)}
            className={g.best ? BEST_CHIP : PLAIN_CHIP}
            aria-label={(g.best ? "Best match: " : "") + "Log to " + text}
          >
            {g.best && <span className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-blue-700 dark:text-blue-300">Best match</span>}
            <span>{text}</span>
            <StatusPill status={g.status} text={gameChipStatus(g, local)} />
          </button>
        );
      })}
      {searching ? (
        <OtherGameSearch
          itemId={card.id}
          sideBet={info.candidates.some((c) => c.teamSide !== null)}
          local={local}
          nowMs={nowMs}
          disabled={disabled}
          onPick={onOtherGame}
          onClose={() => setSearching(false)}
        />
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setSearching(true)}
          className={CHIP + " border-dashed border-[#C9D0DD] bg-transparent text-muted-foreground hover:text-foreground dark:border-white/20"}
        >
          Other game…
        </button>
      )}
    </>
  );
}

// "Other game…": a team-name search across the received day +-1, every supported league (the row's own first). A
// side bet (ML / spread / team total) asks which team; a total or prop logs on the game.
function OtherGameSearch({
  itemId,
  sideBet,
  local,
  nowMs,
  disabled,
  onPick,
  onClose,
}: {
  itemId: string;
  sideBet: boolean;
  local: boolean;
  nowMs: number;
  disabled: boolean;
  onPick: (g: ReviewSearchGame, side: "HOME" | "AWAY" | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ReviewSearchGame[] | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const found = await searchReviewGamesAction(itemId, query);
      if (mine === seq.current) setResults(found);
    } catch {
      if (mine === seq.current) setResults([]);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }

  return (
    // Fits any panel width (2026-12-02: the input plus Search / Cancel ran off the right edge): the input keeps at
    // least 12rem and takes the row, and Search / Cancel (together) wrap under it when the panel is too narrow for all three.
    <div className="w-full min-w-0 basis-full rounded-xl border border-[#E2E6EE] p-2.5 dark:border-white/10">
      <form onSubmit={run} className="flex min-w-0 flex-wrap items-center gap-2">
        <label htmlFor={"other-game-" + itemId} className="sr-only">
          Search for a team
        </label>
        <input
          id={"other-game-" + itemId}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Team name"
          className="min-h-[44px] w-full min-w-0 flex-[1_1_12rem] rounded-xl border border-[#E2E6EE] bg-white px-3 text-[13px] text-foreground outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/[0.04]"
        />
        <div className="flex shrink-0 gap-2">
          <button type="submit" disabled={loading || query.trim().length < 2} className={PLAIN_CHIP}>
            {loading ? "Searching…" : "Search"}
          </button>
          <button type="button" onClick={onClose} className={PLAIN_CHIP + " text-muted-foreground"}>
            Cancel
          </button>
        </div>
      </form>
      {results && (
        <div className="mt-2 flex flex-col gap-1.5">
          {results.length === 0 && <p className="text-xs text-muted-foreground">No games found for that name yesterday, today or tomorrow.</p>}
          {results.map((r) => {
            const day = gameChipDay(r.game.commenceTime, local, nowMs);
            const status = gameChipStatus(r.game, local);
            return (
              <div key={r.sportName + r.game.id} className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 break-words text-xs text-muted-foreground">
                  {leagueLabel(r.sportName)} · {day ? day + " · " : ""}
                  {r.game.awayShort} @ {r.game.homeShort}
                </span>
                <StatusPill status={r.game.status} text={status} />
                {sideBet ? (
                  <>
                    <button type="button" disabled={disabled} onClick={() => onPick(r, "AWAY")} className={PLAIN_CHIP}>
                      {r.game.awayShort}
                    </button>
                    <button type="button" disabled={disabled} onClick={() => onPick(r, "HOME")} className={PLAIN_CHIP}>
                      {r.game.homeShort}
                    </button>
                  </>
                ) : (
                  <button type="button" disabled={disabled} onClick={() => onPick(r, null)} className={PLAIN_CHIP}>
                    Log to this game
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
