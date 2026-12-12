// The one-line matchup a pick or a game is shown with: "Away @ Home" for team sports, "Fighter vs Fighter" for MMA
// (a fight has no home side - lib/ufc-fights.ts - so it reads in the order ESPN lists the fighters: home first).
//
// Pure and client-safe.
export function isFightSport(sportName: string | null | undefined): boolean {
  return (sportName ?? "").toUpperCase() === "MMA";
}

export function matchupText(sportName: string | null | undefined, awayTeam: string, homeTeam: string): string {
  return isFightSport(sportName) ? homeTeam + " vs " + awayTeam : awayTeam + " @ " + homeTeam;
}

// A finished game's matchup with its score. A fight's stored score is 1 for the winner and 0 for the loser (0-0 for a
// draw or no contest), so it reads as who beat whom instead.
export function finalMatchupText(
  sportName: string | null | undefined,
  awayTeam: string,
  homeTeam: string,
  score: { away: number | string; home: number | string }
): string {
  if (isFightSport(sportName)) {
    const home = Number(score.home);
    const away = Number(score.away);
    if (home > away) return homeTeam + " def. " + awayTeam + " (Final)";
    if (away > home) return awayTeam + " def. " + homeTeam + " (Final)";
    return homeTeam + " vs " + awayTeam + " (no winner)";
  }
  return awayTeam + " " + score.away + " @ " + homeTeam + " " + score.home + " (Final)";
}
