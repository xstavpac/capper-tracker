// "Needs review" asks a capper question once per posted name (2026-12-26, widened 2026-12-27). An automated import
// that meets a capper name it can't settle holds each of that capper's picks as its own row with the same capper
// question (ingest-review.ts):
//   - new:  the name is not saved and close to none - one "Create capper" choice (NEW_CAPPER, stored as CAPPER_FUZZY
//           with only the "new-capper" choice);
//   - same: the name is close to a saved capper ("Pixks4Dayzzz" vs "Picks4Dayzzz") - "Use existing capper" or
//           "New capper" (CAPPER_FUZZY with "use-suggestion" + "new-capper").
// Two or more rows with the same question become one prompt whose answer logs every one of them.
//
// Only rows whose ONE question is the capper join a group. A row with its own question (which player, which team,
// which game, a missing total) keeps its own row and asks that, as does a row whose pick could not be stored (a
// choice that is not playable). Pure - safe for the client component and the server.
import type { ReviewCard } from "@/server/data/ingest-review-queue";
import { normalizeName } from "@/lib/fuzzy-match";

export const NEW_CAPPER_CHOICE_ID = "new-capper";
export const USE_SUGGESTION_CHOICE_ID = "use-suggestion";
export type CapperGroupChoiceId = typeof NEW_CAPPER_CHOICE_ID | typeof USE_SUGGESTION_CHOICE_ID;

export type CapperOnlyQuestion = { kind: "new"; typed: string } | { kind: "same"; typed: string; suggestion: string };

type CardLike = Pick<ReviewCard, "questionType" | "choices" | "capperName" | "gameInfo">;
type ChoiceLike = { id: string; capperName?: string; playable?: boolean };

// The capper question a row asks, or null when the row asks anything else. Works on a queue card (playable set) and
// on the stored choices (playable = has a stored pick; the caller passes it in).
export function capperOnlyQuestionOf(questionType: string, choices: readonly ChoiceLike[], fallbackName = ""): CapperOnlyQuestion | null {
  if (questionType !== "CAPPER_FUZZY") return null;
  if (choices.length === 0 || !choices.every((c) => c.playable)) return null;
  const typedChoice = choices.find((c) => c.id === NEW_CAPPER_CHOICE_ID);
  const typed = (typedChoice?.capperName ?? fallbackName).trim();
  if (!typedChoice || !typed) return null;
  if (choices.length === 1) return { kind: "new", typed };
  if (choices.length !== 2) return null;
  const suggestion = choices.find((c) => c.id === USE_SUGGESTION_CHOICE_ID)?.capperName?.trim();
  return suggestion ? { kind: "same", typed, suggestion } : null;
}

export function capperOnlyQuestion(card: CardLike): CapperOnlyQuestion | null {
  if (card.gameInfo) return null;
  return capperOnlyQuestionOf(card.questionType, card.choices, card.capperName);
}

// The name a row would create when its only question is a brand-new capper, else null.
export function newCapperOnlyName(card: CardLike): string | null {
  const q = capperOnlyQuestion(card);
  return q?.kind === "new" ? q.typed : null;
}

// Names the capper insert treats as one capper (capper-find-or-create.ts: lowercase, punctuation stripped; an
// all-punctuation name falls back to its trimmed lowercase spelling, as the unique index does).
export function newCapperKey(name: string): string {
  const normalized = normalizeName(name.trim());
  return normalized || name.trim().replace(/\s+/g, " ").toLowerCase();
}

// Rows share a group when they ask the same question about the same names.
export function capperQuestionKey(q: CapperOnlyQuestion): string {
  return q.kind === "new" ? "new:" + newCapperKey(q.typed) : "same:" + newCapperKey(q.typed) + "|" + newCapperKey(q.suggestion);
}

export type ReviewQueueEntry =
  | { kind: "card"; card: ReviewCard }
  | { kind: "capperGroup"; key: string; question: CapperOnlyQuestion; cards: ReviewCard[] };

// The queue's rows in their order: a group sits where its first row was. A question with a single waiting row stays
// a plain row (its own chips already ask once).
export function groupCapperQuestionCards(cards: readonly ReviewCard[]): ReviewQueueEntry[] {
  const keyOf = new Map<string, string>();
  const byKey = new Map<string, { question: CapperOnlyQuestion; cards: ReviewCard[] }>();
  for (const card of cards) {
    const q = capperOnlyQuestion(card);
    if (!q) continue;
    const key = capperQuestionKey(q);
    keyOf.set(card.id, key);
    const group = byKey.get(key);
    if (group) group.cards.push(card);
    else byKey.set(key, { question: q, cards: [card] });
  }
  const out: ReviewQueueEntry[] = [];
  const placed = new Set<string>();
  for (const card of cards) {
    const key = keyOf.get(card.id);
    const group = key ? byKey.get(key) : undefined;
    if (!key || !group || group.cards.length < 2) {
      out.push({ kind: "card", card });
      continue;
    }
    if (placed.has(key)) continue;
    placed.add(key);
    out.push({ kind: "capperGroup", key, question: group.question, cards: group.cards });
  }
  return out;
}
