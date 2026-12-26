// "Needs review" asks once per new capper (2026-12-26): an automated import that met a capper name that is not saved
// and close to none holds each of that capper's picks as its own row with one "Create capper" choice
// (ingest-review.ts NEW_CAPPER, stored as CAPPER_FUZZY with only the "new-capper" choice). Two or more such rows for
// the same name become one prompt that creates the capper once and logs every one of them.
//
// Only rows whose ONE question is the new capper join a group. A row with its own question (which player, which
// team, which game, a missing total, a near-miss name "same as X?") keeps its own row and asks that, as does a
// row whose pick could not be stored (no playable choice). Pure - safe for the client component and the server.
import type { ReviewCard } from "@/server/data/ingest-review-queue";
import { normalizeName } from "@/lib/fuzzy-match";

export const NEW_CAPPER_CHOICE_ID = "new-capper";

// The name a row would create, or null when the row asks anything else.
export function newCapperOnlyName(card: Pick<ReviewCard, "questionType" | "choices" | "capperName" | "gameInfo">): string | null {
  if (card.questionType !== "CAPPER_FUZZY" || card.gameInfo) return null;
  if (card.choices.length !== 1) return null;
  const only = card.choices[0];
  if (only.id !== NEW_CAPPER_CHOICE_ID || !only.playable) return null;
  const name = (only.capperName ?? card.capperName).trim();
  return name || null;
}

// Names the capper insert treats as one capper (capper-find-or-create.ts: lowercase, punctuation stripped; an
// all-punctuation name falls back to its trimmed lowercase spelling, as the unique index does).
export function newCapperKey(name: string): string {
  const normalized = normalizeName(name.trim());
  return normalized || name.trim().replace(/\s+/g, " ").toLowerCase();
}

export type ReviewQueueEntry =
  | { kind: "card"; card: ReviewCard }
  | { kind: "newCapper"; key: string; capperName: string; cards: ReviewCard[] };

// The queue's rows in their order: a group sits where its first row was. A name with a single waiting row stays a
// plain row (its own "Create capper" chip already asks once).
export function groupNewCapperCards(cards: readonly ReviewCard[]): ReviewQueueEntry[] {
  const byKey = new Map<string, ReviewCard[]>();
  for (const card of cards) {
    const name = newCapperOnlyName(card);
    if (!name) continue;
    const key = newCapperKey(name);
    const list = byKey.get(key);
    if (list) list.push(card);
    else byKey.set(key, [card]);
  }
  const out: ReviewQueueEntry[] = [];
  const placed = new Set<string>();
  for (const card of cards) {
    const name = newCapperOnlyName(card);
    const group = name ? byKey.get(newCapperKey(name)) : undefined;
    if (!name || !group || group.length < 2) {
      out.push({ kind: "card", card });
      continue;
    }
    const key = newCapperKey(name);
    if (placed.has(key)) continue;
    placed.add(key);
    out.push({ kind: "newCapper", key, capperName: name, cards: group });
  }
  return out;
}
