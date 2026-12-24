// The Parlay Generator's primary button (generator-card.tsx): "Generate parlay" until a parlay is on the card,
// then "Regenerate" - the same button, asking for the next parlay. There is no mode control: every build starts
// from the strongest parlay and leans away from legs on today's sent parlays (selection.ts). Pure, client-safe.
export const GENERATE_LABEL = "Generate parlay";
export const REGENERATE_LABEL = "Regenerate";

// `shown`: a parlay with legs is on the card for the current pool, fully revealed. `busy`: a build is running or still
// revealing its legs. `regenerating`: that build is a Regenerate (its busy text says so).
export function generatorPrimaryLabel(shown: boolean, busy: boolean, regenerating = false): string {
  if (busy) return regenerating ? "Regenerating…" : "Generating…";
  return shown ? REGENERATE_LABEL : GENERATE_LABEL;
}
