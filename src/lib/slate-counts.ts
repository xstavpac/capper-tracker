// The Slate Bar's numbers, worked out from the score feed the Live tab already reads
// (getClientScoresForSport: ESPN / MLB Stats API, cached, no database). Pure and
// dependency-light so the server loader and the acceptance test share it.
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";

export type SlateDay = "yesterday" | "today" | "tomorrow";
export const SLATE_DAYS: SlateDay[] = ["yesterday", "today", "tomorrow"];

// Display order of the league chips. `logo` is the league's own logo as ESPN's scoreboard
// reports it (leagues[0].logos, the dark-background variant, since the bar is navy); the college
// leagues have no /teamlogos/leagues image, ESPN uses the NCAA Sports icons for them.
export const SLATE_LEAGUES = [
  { key: "basketball_nba", label: "NBA", logo: "https://a.espncdn.com/i/teamlogos/leagues/500-dark/nba.png" },
  { key: "americanfootball_nfl", label: "NFL", logo: "https://a.espncdn.com/i/teamlogos/leagues/500-dark/nfl.png" },
  { key: "icehockey_nhl", label: "NHL", logo: "https://a.espncdn.com/i/teamlogos/leagues/500-dark/nhl.png" },
  { key: "basketball_ncaab", label: "NCAAB", logo: "https://a.espncdn.com/redesign/assets/img/icons/NCAASports_MensBasketball.png" },
  { key: "americanfootball_ncaaf", label: "NCAAF", logo: "https://a.espncdn.com/redesign/assets/img/icons/NCAASports_Football.png" },
  { key: "baseball_mlb", label: "MLB", logo: "https://a.espncdn.com/i/teamlogos/leagues/500-dark/mlb.png" },
  { key: "basketball_wnba", label: "WNBA", logo: "https://a.espncdn.com/i/teamlogos/leagues/500-dark/wnba.png" },
  // UFC (the MMA sport key): ESPN serves one UFC logo for both backgrounds (leagues[0].logos of mma/ufc/scoreboard).
  { key: "mma_mixed_martial_arts", label: "UFC", logo: "https://a.espncdn.com/i/teamlogos/leagues/500/ufc.png" },
] as const;

// The same logo for a light surface: ESPN's league images come in a "500-dark" variant (for navy,
// the Slate Bar) and a "500" one; the NCAA icons have a single version and pass through.
export function leagueLogoForLight(logo: string): string {
  return logo.replace("/leagues/500-dark/", "/leagues/500/");
}

export type LeagueDayCount = {
  // Games that count toward "{n} games": every game on the day except postponed/cancelled ones.
  games: number;
  live: number;
  // Not started yet.
  pending: number;
  // Finished.
  final: number;
};

export type LeagueSlate = {
  sportKey: string;
  // The league's feed could not be read; its numbers are left out of the strip.
  failed: boolean;
  days: Record<SlateDay, LeagueDayCount>;
};

export type SlateCounts = { leagues: LeagueSlate[] };

export type SlateFeedInput = {
  sportKey: string;
  failed: boolean;
  games: { status: string; commenceTime: string }[];
};

const EMPTY_DAY = (): LeagueDayCount => ({ games: 0, live: 0, pending: 0, final: 0 });

export function buildSlateCounts(feeds: SlateFeedInput[], now: Date = new Date()): SlateCounts {
  const todayKey = easternDateKey(now);
  const keyToDay = new Map<string, SlateDay>([
    [addDaysToDateKey(todayKey, -1), "yesterday"],
    [todayKey, "today"],
    [addDaysToDateKey(todayKey, 1), "tomorrow"],
  ]);

  const leagues = feeds.map((feed): LeagueSlate => {
    const days: Record<SlateDay, LeagueDayCount> = { yesterday: EMPTY_DAY(), today: EMPTY_DAY(), tomorrow: EMPTY_DAY() };
    for (const g of feed.games) {
      if (g.status === "postponed" || g.status === "cancelled") continue;
      const dayKey = easternDateKey(new Date(g.commenceTime));
      // A game still live after midnight (started yesterday evening) is happening today.
      const day = g.status === "live" && dayKey < todayKey ? "today" : (keyToDay.get(dayKey) ?? null);
      if (!day) continue;
      days[day].games += 1;
      if (g.status === "live") days[day].live += 1;
      else if (g.status === "preview") days[day].pending += 1;
      else if (g.status === "final") days[day].final += 1;
    }
    return { sportKey: feed.sportKey, failed: feed.failed, days };
  });
  return { leagues };
}

export type SlateTotals = { live: number; pending: number; final: number; liveTop: string | null; pendingTop: string | null };

// The stats cells for a day: totals across every league, plus the league with the most matching
// live / not-started games (where those cells' links land, since /live shows one league at a time).
export function slateTotals(counts: SlateCounts, day: SlateDay): SlateTotals {
  let live = 0;
  let pending = 0;
  let final = 0;
  let liveTop: { key: string; n: number } | null = null;
  let pendingTop: { key: string; n: number } | null = null;
  for (const l of counts.leagues) {
    const d = l.days[day];
    live += d.live;
    pending += d.pending;
    final += d.final;
    if (d.live > (liveTop?.n ?? 0)) liveTop = { key: l.sportKey, n: d.live };
    if (d.pending > (pendingTop?.n ?? 0)) pendingTop = { key: l.sportKey, n: d.pending };
  }
  return { live, pending, final, liveTop: liveTop?.key ?? null, pendingTop: pendingTop?.key ?? null };
}
