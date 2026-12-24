// Market Pulse's per-pick unit cap. One big play (a 17u win, say) would otherwise swing the whole slate's
// line, so Market Pulse counts any pick over this many units as this many: its live value, its settled
// result, everything that chart and its header add up. Stored units stay as they are, and every other
// view (capper profiles and records, the /picks charts, the dashboard, grading) keeps real units.
// Used by the live-snapshots cron (the stored line) and the Live tab's own valuation (the header number
// and this tab's points), so both sides cap the same way.
import type { LivePortfolioRow } from "@/lib/live-portfolio";

export const MARKET_PULSE_UNIT_CAP = 5;

export const MARKET_PULSE_CAP_NOTE = "Units capped at " + MARKET_PULSE_UNIT_CAP + " per pick";

// A row as Market Pulse counts it. A graded row's official net is scaled by the same factor, so a capped
// 17u win at +100 counts +5u, not +17u.
export function capPulseRow(row: LivePortfolioRow): LivePortfolioRow {
  if (!(row.units > MARKET_PULSE_UNIT_CAP)) return row;
  const units = MARKET_PULSE_UNIT_CAP;
  const netUnits = row.netUnits === null ? null : (row.netUnits * units) / row.units;
  return { ...row, units, netUnits };
}

export function capPulseRows(rows: LivePortfolioRow[]): LivePortfolioRow[] {
  return rows.some((r) => r.units > MARKET_PULSE_UNIT_CAP) ? rows.map(capPulseRow) : rows;
}
