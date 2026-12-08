import {
  getTickerOddsForSport,
  getClientScoresForSport,
  matchScoreToGame,
  LIVE_SPORTS,
  RESOLVABLE_SPORT_KEYS,
  type TickerOddsGame,
  type ScoreGame,
} from "@/server/data/odds";
import { sameEasternDay } from "@/lib/dates";
import { shortTeamName } from "@/lib/pick-team-group";
import { getTeamColor } from "@/lib/team-colors";
import { scoreLogos } from "@/lib/team-logo";
import { teamNamesMatch } from "@/lib/team-name-match";
import { isTickerSportKey } from "@/lib/global-surface-sports";

export type TickerGame = {
  id: string;
  sportKey: string;
  sportLabel: string;
  homeTeam: string;
  awayTeam: string;
  homeShort: string;
  awayShort: string;
  commenceTime: string;
  status: "preview" | "live" | "final" | "postponed" | "cancelled";
  homeScore: number | null;
  awayScore: number | null;
  inningHalf: string | null;
  inningOrdinal: string | null;
  accentColor: string;
  // Team logo URLs (ESPN CDN: the matched score row's, else the built-in pro-league list) and each team's own
  // colour, for the fallback mark when a logo is missing. Null for a team with neither.
  homeLogoUrl: string | null;
  awayLogoUrl: string | null;
  homeColor: string;
  awayColor: string;
};

// The per-sport transform: today's-date filtering + score-matching, pulled
// out of getLiveTickerGames as its own pure function so it's provable
// without touching the DB/network (see live-ticker-acceptance-test.ts) - it
// takes already-fetched odds/scores rather than fetching them itself.
//
// Restricts to today's Eastern calendar day only - the ticker's whole point
// is "what's happening today," not a running feed of everything upcoming.
// sameEasternDay alone still lets through a not-yet-started later-today game
// (it compares calendar dates, not time-of-day), so this isn't just
// "started or later today" - it's "today," full stop. A prior
// `|| gameDate > now` clause here let ANY future day's games through too
// (NFL odds are posted for the whole week at once), which is what caused
// games 2-3 days out to show up in the ticker.
export function buildTickerGamesForSport(
  sportKey: string,
  sportLabel: string,
  allOdds: TickerOddsGame[],
  scores: ScoreGame[],
  now: Date
): TickerGame[] {
  const todaysOdds = allOdds.filter((game) => {
    const gameDate = new Date(game.commenceTime);
    return sameEasternDay(gameDate, now);
  });

  return todaysOdds.map((game): TickerGame => {
    const score = matchScoreToGame(scores, game, sportKey);
    const logos = scoreLogos(score, sportKey, game);
    return {
      id: game.id,
      sportKey,
      sportLabel,
      homeTeam: game.homeTeam,
      awayTeam: game.awayTeam,
      homeShort: shortTeamName(game.homeTeam, sportLabel),
      awayShort: shortTeamName(game.awayTeam, sportLabel),
      commenceTime: game.commenceTime,
      status: score?.status ?? "preview",
      homeScore: parseScore(score, game.homeTeam, sportKey),
      awayScore: parseScore(score, game.awayTeam, sportKey),
      inningHalf: score?.inningHalf ?? null,
      inningOrdinal: score?.inningOrdinal ?? null,
      accentColor: getTeamColor(sportKey, game.homeTeam) ?? "#64748B",
      homeLogoUrl: logos.home,
      awayLogoUrl: logos.away,
      homeColor: getTeamColor(sportKey, game.homeTeam) ?? "#64748B",
      awayColor: getTeamColor(sportKey, game.awayTeam) ?? "#64748B",
    };
  });
}

// Interleaved by commence time (not grouped by sport) so the ticker reads as
// one continuous "what's happening right now across every sport" feed
// rather than four separate single-sport blocks back to back. Pure, own
// function for the same testability reason as buildTickerGamesForSport.
export function interleaveByCommenceTime(perSport: TickerGame[][]): TickerGame[] {
  return perSport.flat().sort((a, b) => new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime());
}

// Public marketing-page ticker's data source. Reads the same OddsSnapshot
// (same day key, same season gating, same write-path invalidation) and the
// same getLiveScoresForSport the authenticated /live page runs on (see
// live/page.tsx), so this never drifts from what the real product shows - but
// the odds side is the slim getTickerOddsForSport slice, since the ticker only
// renders teams/start times and this runs on every document load.
//
// Scoped to RESOLVABLE_SPORT_KEYS, not the full LIVE_SPORTS list - NHL is
// in LIVE_SPORTS (odds display only) but has no real live-score source
// wired up (getLiveScoresForSport returns [] for it), so it can never show
// a real score or LIVE state here; a ticker with no live/score data for a
// sport isn't "genuinely live," so it's left out rather than shown as a
// permanently-blank segment.
// The sports the ticker (and its public score feeds) carry: every resolvable
// sport except the ones kept off all-league surfaces (NCAAB - see
// global-surface-sports.ts).
export const TICKER_SPORT_KEYS = RESOLVABLE_SPORT_KEYS.filter(isTickerSportKey);

export async function getLiveTickerGames(): Promise<TickerGame[]> {
  const now = new Date();
  const perSport = await Promise.all(
    TICKER_SPORT_KEYS.map(async (sportKey) => {
      const sportLabel = LIVE_SPORTS.find((s) => s.key === sportKey)?.label ?? sportKey;
      const [allOdds, scores] = await Promise.all([getTickerOddsForSport(sportKey), getClientScoresForSport(sportKey)]);
      return buildTickerGamesForSport(sportKey, sportLabel, allOdds, scores, now);
    })
  );

  return interleaveByCommenceTime(perSport);
}

export type LiveScoresBySport = Record<string, ScoreGame[]>;

// The ticker's client-side poll source: every RESOLVABLE sport's live scores in
// one payload, keyed by sport, so an open tab makes ONE request per poll
// instead of one per sport. Each entry is exactly what
// getLiveScoresForSport(sportKey) returns (the old per-sport
// /api/public/live-scores?sport= response), unmodified - the client just
// looks up its own sport's array.
//
// A sport whose fetch throws is left OUT of the map (and reported in
// `failed`) rather than failing the whole response or being sent as []: the
// client treats a missing sport as "no update, keep what's shown", where an
// empty array would read as "the feed says no games".
export async function getAllLiveScores(
  fetchScores: (sportKey: string) => Promise<ScoreGame[]> = getClientScoresForSport
): Promise<{ scoresBySport: LiveScoresBySport; failed: string[] }> {
  const settled = await Promise.allSettled(TICKER_SPORT_KEYS.map((sportKey) => fetchScores(sportKey)));
  const scoresBySport: LiveScoresBySport = {};
  const failed: string[] = [];
  settled.forEach((result, i) => {
    const sportKey = TICKER_SPORT_KEYS[i];
    if (result.status === "fulfilled") scoresBySport[sportKey] = result.value;
    else failed.push(sportKey);
  });
  return { scoresBySport, failed };
}

// teamNamesMatch, not ===: scores[].name is score-source-spelled, teamName is
// the odds game's - same cross-source join as matchScoreToGame.
function parseScore(
  score: { scores: { name: string; score: string }[] | null } | undefined,
  teamName: string,
  sportKey: string
): number | null {
  const raw = score?.scores?.find((s) => teamNamesMatch(s.name, teamName, sportKey))?.score;
  if (raw === undefined) return null;
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? null : n;
}
