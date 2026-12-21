# Daily scoreboard of capper records (`capper_day_records`)

One row per account x capper x Eastern day x league x category x prop market x bet type x period x stake (MAX plays
apart), holding that day's counts and units. The panels that today recount every graded pick will add up these small
rows instead (later PRs). Step 1 (this table) changes nothing on any page.

## How it stays right

The database keeps it up to date, not the app. Two triggers on `picks` (migration
`20261221210000_add_capper_day_records`) call `capper_day_records_apply(row, sign)`: `-1` for the old row of an update
or a deleted row, `+1` for the new row of an update or an inserted row. So every write path is covered with no app
code: `insertPicksInTransaction` (catalog import, Telegram ingest, bot API, manual form, MLP import, ingest review,
recipient fan-out), the private-client history copy (raw `INSERT .. SELECT`), grading, manual grades and their carry to
copies, MLP settles, capper merges, category / ML-side backfills, deletes (one pick, a capper or an account by cascade)
and any SQL run by hand.

- `picks_scoreboard_insert_delete`: `AFTER INSERT OR DELETE`, every row.
- `picks_scoreboard_update`: `AFTER UPDATE OF` the 15 columns the scoreboard reads, and only `WHEN` one of them actually
  changed (gradedAt only from null to set or back). EV checks, uniqueKey restamps and label updates never fire it.

A `TRUNCATE picks` or a session that disables triggers would bypass it; the nightly check (later PR) recounts from
`picks` with `findScoreboardDrift` (`server/data/capper-day-records.ts`) and fixes any key that differs.

## Columns

- **Game day** (Eastern day of `gameTime`): `picks` (any status), `graded` (gradedAt set), `wins`, `losses`, `pushes`,
  `unitsWon` (WIN profit, odds 0 left out, the WIN_UNITS float8 value rounded to 9 places), `unitsLost`, `unitsRisked`,
  `zeroOddsWins`, and for the Parlay Generator's scoring `pricedWins`, `pricedLosses`, `breakEvenSum` (real-price-sql.ts).
- **Posted day** (Eastern day of `datePosted`): `postedPicks`, `postedWins`, `postedLosses`, `postedPushes`,
  `postedUnitsWon`, `postedUnitsLost` - Most Active, Biggest Winners and the weekly "posted" counts.

Units are `NUMERIC(18,9)`: adding a pick and taking it back out returns a row exactly to its old value. Today's SQL sums
float8 in pick order, so a scoreboard total can differ from it in the 9th decimal place; displayed values round to 2.

No foreign keys on purpose: a capper / account delete cascades to `picks`, whose delete trigger writes here. Rows whose
counters all reach 0 stay until the nightly check removes them; readers sum, so they add nothing.

## Cost (prod, 2026-12-21)

About 55,200 rows (~10 MB heap, ~5 MB primary key) for 74,800 picks. Each pick write adds two upserts: about 0.1 ms per
pick measured locally (an 8,000-pick copy 1.1 s vs 0.28 s without). The migration locks `picks` writes while it fills
the table (a few seconds).
