// The grade-picks cron's live snapshot value for one user: the same number the
// /picks page's Live mode shows ("if every game ended at the current score",
// computeLivePortfolio), built from what the cron holds instead of from every
// one of the user's rows. Pure and client-safe; the reads are in
// server/data/live-snapshot-cron.ts.
//
// How each of the slate's picks is valued, and where the cron gets it:
//   graded (WIN / LOSS / PUSH)       -> SlateTotals (one SQL row per user), at the
//                                       official net: each WIN rounded to the cent,
//                                       exactly as toLivePortfolioRows rounds it
//   pending, game within 6 h, league  -> a LivePortfolioRow, valued on the score feed
//     the feed carries                   like the browser does. Read by the cron's
//                                       due-pending read, or - for picks waiting on a
//                                       grading retry, which that read skips - by
//                                       the narrow retry read
//   pending, game more than 6 h out   -> counted Pending: the feed matches a game only
//                                       within 6 h of the pick's start, and no such
//                                       game can have started yet
//   pending, a league with no feed    -> counted Pending (no sportKey in the browser)
import { computeLivePortfolio, type LivePortfolio, type LivePortfolioBase, type LivePortfolioRow, type ScoresBySport } from "@/lib/live-portfolio";

// One user's slate, aggregated in SQL (readSlateTotals).
export type SlateTotals = {
  settled: number;
  // Sum over WIN picks (odds <> 0) of round(winUnits x 100): cents, exact.
  winCents: number;
  lossUnits: number;
  // Units of every graded pick (W / L / P).
  settledRisk: number;
  // PENDING picks whose game starts within 6 h (any league, retry-waiting included).
  pendingDue: number;
  // ...of those, the ones in a league the score feed doesn't carry.
  pendingOther: number;
  // ...of the rest, the ones waiting on a grading retry (the due read skips them).
  retryWaiting: number;
  // PENDING picks whose game starts more than 6 h from now.
  pendingLater: number;
};

export function baseFromTotals(t: SlateTotals): LivePortfolioBase {
  return {
    net: t.winCents / 100 - t.lossUnits,
    risk: t.settledRisk,
    settled: t.settled,
    pending: t.pendingLater + t.pendingOther,
  };
}

// The rows the cron must hold for its value to be complete: every pending pick
// within 6 h in a league the feed carries. Anything else (a read capped at 500,
// a pick graded elsewhere mid-run) and the snapshot is skipped, not guessed.
export function rowsAreComplete(rows: LivePortfolioRow[], t: SlateTotals): boolean {
  return rows.length === t.pendingDue - t.pendingOther;
}

export function cronSnapshotPortfolio(rows: LivePortfolioRow[], t: SlateTotals, scoresBySport: ScoresBySport, now: Date): LivePortfolio {
  return computeLivePortfolio(rows, scoresBySport, now, baseFromTotals(t));
}
