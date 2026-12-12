// The name a league is shown with on screen. Sport rows and LIVE_SPORTS labels are internal keys that filters, links,
// lookups and grading all match on, and one of them is not what users know the league as: the "MMA" row holds UFC
// fights only (lib/ufc-fights.ts), so it reads "UFC". Display only - never pass the result back as a key.
//
// Pure and client-safe.
const DISPLAY_NAMES: Record<string, string> = { MMA: "UFC" };

export function leagueLabel(name: string): string {
  return DISPLAY_NAMES[name.toUpperCase()] ?? name;
}
