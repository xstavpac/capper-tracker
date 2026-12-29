// The "send a test pick" line in the Set up my bot walk-through: the next game that hasn't started, in any token
// league, from the stored 7-day schedule, written the way the Catalog Import parser reads it ("NBA Boston Celtics ML").
// A test pick is really saved (the endpoint has no dry run), so it goes on a game that hasn't started, under the
// capper "Bot test", and the walk-through offers to remove it. Pure, so the server and its test share it.
import type { StoredScheduleGame } from "@/lib/schedule-store";

export const BOT_TEST_CAPPER = "Bot test";

// The schedule store's sport keys for the token leagues, with the code the parser reads in front of a team.
export const BOT_TEST_LEAGUES: { sportKey: string; code: string }[] = [
  { sportKey: "basketball_nba", code: "NBA" },
  { sportKey: "icehockey_nhl", code: "NHL" },
  { sportKey: "americanfootball_nfl", code: "NFL" },
  { sportKey: "basketball_ncaab", code: "NCAAB" },
  { sportKey: "americanfootball_ncaaf", code: "NCAAF" },
  { sportKey: "baseball_mlb", code: "MLB" },
  { sportKey: "basketball_wnba", code: "WNBA" },
];

// Used when no stored game fits (off-season everywhere, or the schedule couldn't be read).
export const BOT_TEST_FALLBACK = "NBA Boston Celtics ML";

// At least this long before the start, so the test pick is saved before the game begins.
export const BOT_TEST_LEAD_MS = 30 * 60 * 1000;

export type BotTestLine = { text: string; startsAt: string | null };

export function botTestLine(
  byLeague: { code: string; rows: { games: StoredScheduleGame[] }[] }[],
  nowMs: number
): BotTestLine {
  let best: { code: string; game: StoredScheduleGame; at: number } | null = null;
  for (const { code, rows } of byLeague) {
    for (const row of rows) {
      for (const game of row.games) {
        if (game.status !== "preview" || !game.home) continue;
        const at = Date.parse(game.start);
        if (!Number.isFinite(at) || at - nowMs < BOT_TEST_LEAD_MS) continue;
        if (!best || at < best.at) best = { code, game, at };
      }
    }
  }
  if (!best) return { text: BOT_TEST_FALLBACK, startsAt: null };
  return { text: `${best.code} ${best.game.home} ML`, startsAt: best.game.start };
}
