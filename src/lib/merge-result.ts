// What the UI says once a capper merge finishes (see mergeCappers): which capper was folded into which, how many
// picks moved, and how many duplicate copies of a bet both cappers held were removed.
//
// Pure, and typed structurally so client components can import it without pulling in server code.
export type MergeSummary = {
  primaryName: string;
  duplicateName: string;
  mergedPickCount: number;
  duplicatesRemoved: number;
};

const plural = (n: number, one: string, many: string) => n + " " + (n === 1 ? one : many);

export function mergeResultTitle(s: MergeSummary): string {
  return "Merged " + s.duplicateName + " into " + s.primaryName;
}

export function mergeResultDetail(s: MergeSummary): string {
  const parts = [plural(s.mergedPickCount, "pick moved", "picks moved")];
  if (s.duplicatesRemoved > 0) parts.push(plural(s.duplicatesRemoved, "duplicate removed", "duplicates removed"));
  return parts.join(" · ");
}

// The capper profile page navigates away as soon as its merge finishes (the merged capper's page no longer exists),
// so the summary rides along in sessionStorage and is shown once on the surviving capper's page.
export const mergeResultStorageKey = (survivingCapperId: string) => "merge-result:" + survivingCapperId;
