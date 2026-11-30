// Which of a screenshot import's open questions go to Needs review, and the shape they are sent in. Pure and
// client-safe. Only questions left UNANSWERED go: an explicit Skip stays skipped, and so does a possible duplicate
// (the review queue has no duplicate question).
import type { ParsedPick } from "@/lib/parse-catalog";

/** One open question as the form sends it. The server matches the games and builds the choices itself. */
export type ScreenshotQuestion =
  // An unanswered "which team / player?". capperSuggestion: the near-miss capper question was left open too.
  | { type: "AMBIGUOUS"; pick: ParsedPick; capperSuggestion?: string }
  // An unanswered "no number in this total - use the market line?".
  | { type: "MISSING_TOTAL_LINE"; pick: ParsedPick; inferredLine: number; reason: "missing" | "garbled" }
  // An unanswered "this game is days away - is it the right one?".
  | { type: "FAR_FUTURE_GAME"; pick: ParsedPick };

export const MAX_SCREENSHOT_QUESTIONS = 100;

export type OpenPickState = {
  idx: number;
  ambiguous: boolean;
  // Skipped as a duplicate (explicitly or by never answering).
  duplicateSkipped: boolean;
  totalLine?: { inferredLine: number; reason: "missing" | "garbled"; choice?: "confirm" | "reject" };
  farFuture?: { choice?: "import" | "skip" };
};

export type OpenQuestionKind = "AMBIGUOUS" | "MISSING_TOTAL_LINE" | "FAR_FUTURE_GAME";

/** The one question a pick waits on, or null when it has none (it imports, or the user decided to skip it). */
export function openQuestionFor(e: OpenPickState): OpenQuestionKind | null {
  if (e.ambiguous) return "AMBIGUOUS";
  if (e.duplicateSkipped) return null;
  if (e.totalLine && e.totalLine.choice !== "confirm") {
    return e.totalLine.choice === undefined && e.farFuture?.choice !== "skip" ? "MISSING_TOTAL_LINE" : null;
  }
  if (e.farFuture && e.farFuture.choice === undefined) return "FAR_FUTURE_GAME";
  return null;
}
