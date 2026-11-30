// How close a GameResult's actual gameDate must be to a pick's own gameTime
// to be treated as the SAME game, not just the same two teams. The same
// matchup can appear multiple times within a few days (an MLB series is 2-4
// consecutive-day games against the same opponent, all sharing identical
// home/away team names) - team names alone can't tell them apart. 6 hours is
// tight enough to reject "a different day's game in this series" (typically
// ~24h apart) while still tolerating the normal slop between a pick's
// recorded gameTime and the game's real start (rain delays,
// odds-API-vs-schedule discrepancies). A postponed-and-replayed-next-day game
// will correctly fail to match here and stay Pending rather than risk
// grading against the wrong day.
//
// Client-safe (no imports): grading (server/data/grading.ts), the Live board's
// matchPicksToGame and the /picks live portfolio's feed matcher
// (lib/live-portfolio.ts) all read this one value, so a pick matches the same
// game in the browser as it grades against on the server.
export const MAX_GAME_TIME_DRIFT_MS = 6 * 3600000;
