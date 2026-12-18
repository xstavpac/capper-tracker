// The private client portal's pure rules (no DB): summing the shared daily rollup into one client's record, and which
// days a client may open. The reads live in server/data/portal.ts.
//
// Every client reads the SAME cached rows (the source account's picks, rolled up by Eastern day of the game). A
// client's record is those rows from their own history start onward, summed here in JS, so a new client adds no
// query and no egress.
import { addDaysToDateKey, easternDateKey } from "@/lib/dates";

// One Eastern day of the source account's picks, as the rollup query returns it.
export type PortalDayRow = {
  day: string; // YYYY-MM-DD, Eastern day of gameTime
  wins: number;
  losses: number;
  pushes: number;
  pending: number;
  unitsWon: number;
  unitsLost: number;
  unitsRisked: number; // units on WIN, LOSS and PUSH picks (ROI's denominator, as on the dashboard)
};

export type PortalRecordTotals = { wins: number; losses: number; pushes: number; unitsWon: number; unitsLost: number; unitsRisked: number };

// How far ahead a client may look: picks already posted for upcoming games.
export const PORTAL_DAYS_AHEAD = 7;

// The client's totals: every rollup day from their history start through today (future days hold no graded picks
// anyway; pending picks never count).
export function portalTotalsFrom(rows: PortalDayRow[], historyFromKey: string): PortalRecordTotals {
  const t: PortalRecordTotals = { wins: 0, losses: 0, pushes: 0, unitsWon: 0, unitsLost: 0, unitsRisked: 0 };
  for (const r of rows) {
    if (r.day < historyFromKey) continue;
    t.wins += r.wins;
    t.losses += r.losses;
    t.pushes += r.pushes;
    t.unitsWon += r.unitsWon;
    t.unitsLost += r.unitsLost;
    t.unitsRisked += r.unitsRisked;
  }
  return t;
}

// The days a client can open, newest first: days with picks, from their history start to a week ahead.
export function portalDayList(rows: PortalDayRow[], historyFromKey: string, now: Date): string[] {
  const last = addDaysToDateKey(easternDateKey(now), PORTAL_DAYS_AHEAD);
  return rows
    .filter((r) => r.day >= historyFromKey && r.day <= last && r.wins + r.losses + r.pushes + r.pending > 0)
    .map((r) => r.day)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
}

// The day to show for ?day=: a listed day as asked, else today when it has picks, else the newest listed day on or
// before today, else the earliest upcoming one. null when the client has no days at all.
export function portalDayToShow(raw: string | null | undefined, days: string[], now: Date): string | null {
  if (days.length === 0) return null;
  if (raw && days.includes(raw)) return raw;
  const today = easternDateKey(now);
  const pastOrToday = days.find((d) => d <= today);
  return pastOrToday ?? days[days.length - 1];
}

// The rollup's start: the earliest history start among the listed clients (all of them, so a paused client who is
// resumed is still covered), or the given client's own when the list is empty.
export function portalRollupFromKey(historyFromKeys: string[], ownKey: string): string {
  let min = ownKey;
  for (const k of historyFromKeys) if (k < min) min = k;
  return min;
}
