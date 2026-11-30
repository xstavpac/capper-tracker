// A team's overall record, as the score feed already sends it with every game - no extra request and no DB read.
// Shown next to each team's name in the Live tab game card's two team headers ("Raiders (2–9) — 10 picks").
//
// What the feeds carry (checked live 2026-11-30):
//   ESPN scoreboard (NFL, NCAAF, NBA, NCAAB, WNBA): competitors[].records[] with { type: "total", summary: "8-3" }
//   ESPN scoreboard (NHL): no "total" row - { type: "ytd", summary: "11-14-2" }, i.e. W-L-OTL as ESPN gives it
//   MLB Stats API schedule: teams.{home,away}.leagueRecord { wins, losses, ties }
// Anything else (missing, malformed) is no record, and the header shows nothing for it.
//
// Pure and dependency-light so both the score-feed mapping (server) and the cards (client) can import it.
import { teamNamesMatch } from "@/lib/team-name-match";

const RECORD = /^\d{1,3}(?:-\d{1,3}){1,2}$/;

// ESPN: the overall ("total") row, else NHL's year-to-date row. "8-3" / "11-14-2", or null.
export function espnCompetitorRecord(competitor: unknown): string | null {
  const records = (competitor as { records?: unknown } | null | undefined)?.records;
  if (!Array.isArray(records)) return null;
  const pick = (type: string) => records.find((r) => r && typeof r === "object" && (r as { type?: unknown }).type === type) as { summary?: unknown } | undefined;
  const summary = (pick("total") ?? pick("ytd"))?.summary;
  return typeof summary === "string" && RECORD.test(summary.trim()) ? summary.trim() : null;
}

// MLB Stats API leagueRecord: "64-58" (ties only when there are some).
export function mlbLeagueRecord(leagueRecord: unknown): string | null {
  const r = leagueRecord as { wins?: unknown; losses?: unknown; ties?: unknown } | null | undefined;
  if (!r || !Number.isInteger(r.wins) || !Number.isInteger(r.losses)) return null;
  const ties = Number.isInteger(r.ties) && (r.ties as number) > 0 ? "-" + r.ties : "";
  return r.wins + "-" + r.losses + ties;
}

// Each board team's record, found by team NAME in the score feed's game (never by home/away position: at a
// neutral site the feed and the odds board can disagree on who is home). null for a team the feed's game
// doesn't name exactly once, or that has no record.
export function boardTeamRecords(
  score: { homeTeam: string; awayTeam: string; homeRecord?: string | null; awayRecord?: string | null } | null | undefined,
  game: { homeTeam: string; awayTeam: string },
  sportKey?: string
): { away: string | null; home: string | null } {
  const recordOf = (team: string): string | null => {
    if (!score) return null;
    const isHome = teamNamesMatch(score.homeTeam, team, sportKey);
    const isAway = teamNamesMatch(score.awayTeam, team, sportKey);
    if (isHome === isAway) return null;
    return (isHome ? score.homeRecord : score.awayRecord) ?? null;
  };
  return { away: recordOf(game.awayTeam), home: recordOf(game.homeTeam) };
}

// "2-9" -> "2–9" (en dash), for display.
export const formatTeamRecord = (record: string) => record.replace(/-/g, "–");
