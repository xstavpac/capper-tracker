// The EV columns a pick is inserted with (insertPicksInTransaction, subscriptions.ts). Pure.
//
// The import computes EV against the odds data it already loaded (evImportFields, ev-check.ts) and carries the result
// on the row. This decides, once, at insert, whether the pick gets EV at all, and turns that result into columns:
//   - no EV (all EV columns null, whatever the row carried): not a full-game ML / spread / total, no side or line the
//     pick can be priced at, a DEFAULTED (placeholder -110) price, invalid odds, a sport with no odds feed, or a game
//     that has already started.
//   - EV: evStatus 'positive' / 'negative' from the import's number, or 'unavailable' when the import had none (no
//     market, too few books, line mismatch, or a caller that computes none - the manual form). The ev-check cron
//     rechecks every one of them at T-20 / T-2.
//   - imported less than EV_T20_SKIP_IF_IMPORTED_WITHIN_MIN before the start: evT20DoneAt is stamped now, so the pick
//     skips T-20 and gets only T-2.
//   - a market price taken from Pinnacle: 'unavailable' / priced_at_sharp, whatever the import computed, with both
//     checks stamped done so the ev-check cron never claims it (no badge, and no market added to its requests).
import { totalSideFromText } from "./bet-line";
import { EV_T20_SKIP_IF_IMPORTED_WITHIN_MIN, evSpecForPick, importStatus, pricedAtSharp, profitPerUnit, type EvSource, type EvStatus, type EvUnavailableReason } from "./ev";

// What the import carries on a row (all optional: most callers carry none).
export type EvImportFields = {
  evImportPct?: number | null;
  evFairProb?: number | null;
  evSource?: EvSource | null;
  evSharpLine?: number | null;
  evSharpOdds?: number | null;
  // Why the import had no number (null / absent when it had one, or computed none at all - the manual form).
  evUnavailableReason?: EvUnavailableReason | null;
};

export type EvInsertColumns = {
  evImportPct: number | null;
  evCurrentPct: number | null;
  evFairProb: number | null;
  evSource: EvSource | null;
  evStatus: EvStatus | null;
  evSharpLine: number | null;
  evSharpOdds: number | null;
  evCheckedAt: Date | null;
  evT20DoneAt: Date | null;
  // Set only for a pick that is never to be checked (priced_at_sharp); absent otherwise.
  evT2DoneAt?: Date;
  evUnavailableReason: EvUnavailableReason | null;
};

export const NO_EV_COLUMNS: EvInsertColumns = {
  evImportPct: null,
  evCurrentPct: null,
  evFairProb: null,
  evSource: null,
  evStatus: null,
  evSharpLine: null,
  evSharpOdds: null,
  evCheckedAt: null,
  evT20DoneAt: null,
  evUnavailableReason: null,
};

export type EvStampRow = EvImportFields & {
  betType: string;
  period?: string | null;
  pickedSide?: string | null;
  betDetail?: string | null;
  line?: number | null;
  odds: number;
  oddsSource?: string | null;
  oddsBook?: string | null;
  gameTime: Date;
};

export function evInsertColumns(row: EvStampRow, opts: { sportHasOdds: boolean; now: Date }): EvInsertColumns {
  const { now } = opts;
  if (!opts.sportHasOdds) return NO_EV_COLUMNS;
  if (row.oddsSource === "DEFAULTED") return NO_EV_COLUMNS;
  if (!Number.isFinite(profitPerUnit(row.odds))) return NO_EV_COLUMNS;
  if (!(row.gameTime.getTime() > now.getTime())) return NO_EV_COLUMNS;
  const spec = evSpecForPick({
    betType: row.betType,
    period: row.period,
    pickedSide: row.pickedSide,
    totalSide: row.betType === "TOTAL" ? totalSideFromText(row.betDetail ?? null) : null,
    line: row.line,
  });
  if (!spec) return NO_EV_COLUMNS;
  if (pricedAtSharp(row)) return { ...NO_EV_COLUMNS, evStatus: "unavailable", evUnavailableReason: "priced_at_sharp", evT20DoneAt: now, evT2DoneAt: now };

  const skipT20 = row.gameTime.getTime() - now.getTime() < EV_T20_SKIP_IF_IMPORTED_WITHIN_MIN * 60_000;
  const pct = typeof row.evImportPct === "number" && Number.isFinite(row.evImportPct) ? row.evImportPct : null;
  if (pct === null) {
    return { ...NO_EV_COLUMNS, evStatus: "unavailable", evSharpLine: row.evSharpLine ?? null, evT20DoneAt: skipT20 ? now : null, evUnavailableReason: row.evUnavailableReason ?? null };
  }
  return {
    evImportPct: pct,
    evCurrentPct: pct,
    evFairProb: row.evFairProb ?? null,
    evSource: row.evSource ?? null,
    evStatus: importStatus(pct),
    evSharpLine: row.evSharpLine ?? null,
    evSharpOdds: row.evSharpOdds ?? null,
    evCheckedAt: now,
    evT20DoneAt: skipT20 ? now : null,
    evUnavailableReason: null,
  };
}
