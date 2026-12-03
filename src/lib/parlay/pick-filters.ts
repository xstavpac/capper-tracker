// The Parlay Generator's filter step for the picks you chose yourself (the slip), the same in
// every Fill from: Best available never reads the slip (generator.ts snapshotForFill), so this
// is Combined and Your picks only. Generated legs go through qualifyPick (generator.ts), which
// runs the same Bet Types test (keepsPick) first.
//
// Which filters hold for your own picks, and why:
//   Bet types (Include Picks)  - yes, in every mode. A pick outside the selected categories is
//                                skipped: never a leg, never offered in the Swap modal.
//   Include live games         - yes (slipPickUsable, generator.ts) - unchanged.
//   Leagues                    - yes: a league left out takes its picks out of the slip itself.
//   Max legs per game          - yes - unchanged.
//   Pick Mix                   - Combined: your legs count toward their category's share, as
//                                before. Your picks only: off (it shapes generated legs).
//   Minimum capper win rate    - no: it grades the capper's record, not your choice. Disabled
//   Favorite cappers only        under Your picks only; under Combined it shapes the generated
//                                legs only.
//
// Pure and client-safe: the card counts the skipped picks with the same function the engine uses.
import { BET_CATEGORIES, BET_CATEGORY_LABELS, betCategory, type BetCategoryInput, type BetCategoryResult } from "@/lib/parlay/bet-category";
import { keepsPick, type IncludeSelection } from "@/lib/parlay/include-picks";

export type SlipFilterResult<P> = {
  kept: P[];
  skipped: P[];
  // The categories of the skipped picks, in display order (UNCLASSIFIED last).
  categories: BetCategoryResult[];
};

export function filterSlipPicks<P extends BetCategoryInput>(picks: readonly P[], include: IncludeSelection): SlipFilterResult<P> {
  const kept: P[] = [];
  const skipped: P[] = [];
  for (const p of picks) (keepsPick(include, p) ? kept : skipped).push(p);
  const seen = new Set(skipped.map((p) => betCategory(p)));
  const categories: BetCategoryResult[] = [...BET_CATEGORIES, "UNCLASSIFIED" as const].filter((c) => seen.has(c));
  return { kept, skipped, categories };
}

const categoryLabel = (c: BetCategoryResult) => (c === "UNCLASSIFIED" ? "Other" : BET_CATEGORY_LABELS[c]);

// "2 of your picks skipped by your bet-type filter (Props)" - null when none were.
export function skippedByFilterNote(count: number, categories: readonly BetCategoryResult[]): string | null {
  if (count <= 0) return null;
  return `${count} of your picks skipped by your bet-type filter (${categories.map(categoryLabel).join(", ")})`;
}

// The per-pick note in the result's dropped list.
export function skippedPickNote(pick: BetCategoryInput): string {
  return `skipped by your bet-type filter (${categoryLabel(betCategory(pick))}) — not used`;
}

// Hover titles for the filters that only describe cappers, disabled under Your picks only.
export const MIN_WIN_RATE_MY_PICKS_TITLE = "Minimum capper win rate grades cappers' records — it doesn't apply to picks you chose yourself.";
export const FAVORITES_MY_PICKS_TITLE = "Favorite Cappers Only picks which cappers' picks the generator adds — it doesn't apply to picks you chose yourself.";
export const PICK_MIX_MY_PICKS_TITLE = "Pick Mix shapes the generated legs — Your picks only builds from your picks as they rank.";
