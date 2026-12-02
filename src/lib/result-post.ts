// "Looks like a result post": a Telegram line carrying a graded-result marker - a capper's recap of a pick that
// already settled, not a new pick. Only ever a NOTE on a held review row (ingest-review.ts); it never holds or skips a
// line by itself (a recap of a finished game is held anyway: the game was final when the line arrived).
//
// Markers: check / cross emoji (✅ ❌ ✔ ✖ ✔️ ✖️ ☑️ ❎), a W / L / P result tag standing alone, "cash" / "cashed" /
// "winner", and a signed unit result ("+1.2u", "-2 units"). A plain price ("-110", "+150") is not a unit result.
const EMOJI = /[✅❌✔✖☑❎]/u;
const RESULT_TAG = /(?:^|[\s(\[|:-])(W|L|P)(?=$|[\s)\].!|:,-])/;
const WORDS = /\b(cash(?:ed|ing)?|winner|winners)\b/i;
const UNIT_RESULT = /(?:^|\s|\()[+-]\s?\d+(?:\.\d+)?\s?u(?:nits?)?\b/i;

export const RESULT_POST_NOTE = "Looks like a result post";

export function looksLikeResultPost(text: string): boolean {
  return EMOJI.test(text) || RESULT_TAG.test(text) || WORDS.test(text) || UNIT_RESULT.test(text);
}
