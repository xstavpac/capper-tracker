# Daily scoreboard of capper records (`capper_day_records`)

One row per account x capper x Eastern day x league x category x prop market x bet type x period x stake (MAX plays
apart), holding that day's counts and units. Pages add up these small rows instead of recounting every graded pick.

## Readers (`server/data/scoreboard-fragments.ts`)

A window is an instant range on gameTime (or datePosted), usually not on Eastern midnights (LAST_7 = now - 7 x 24 h).
`windowSplitSql` splits it: the whole Eastern days inside come from the scoreboard, the part before the first whole day
and after the last one come from `picks` (at most a day each, through `picks_userId_gameTime_idx` /
`picks_user_posted_idx`), and a window with no whole day is read from `picks` alone. ALL is the whole scoreboard.
Numbers equal the picks-scanning fragments' (parity test `scoreboard-window-totals-db-acceptance-test.ts`; prod checked
2026-12-21), except units, which are NUMERIC per-pick values summed instead of float8 in pick order (within 1e-7).

- `scoreboardWindowTotalsSelect` = `windowTotalsSelect`: /cappers (ut, lt, fs), capper page (totals, sportTotals, stakes),
  dashboard all-time totals.
- `scoreboardCategoryTilesSelect` = `categoryTilesSelect`: dashboard tiles, capper page tiles.
- `scoreboardWeeklyTrendSelect` = `weeklyTrendSelect`: the dashboard stat cards' weekly posted / graded rows.
- `scoreboardSavantGroupsSelect` = League Savant's `sv_g`: per league and roster capper from the league's window start
  (whole days from the scoreboard; the league's first part day, and the last-30-day line's part day, from `picks` per
  league through `picks_sportId_status_gameTime_idx`). Prod 2026-12-21: 2.6k buffers instead of 18.8k, same 721 rows.
- `scoreboardPostedSinceCappersSelect`: the cappers with a pick posted since an instant (Best / Worst last 20's
  "active in the last 14 days"), from the posted counters plus that first day from `picks_user_posted_idx`. Prod: 2.6k
  buffers for the whole Best / Worst read instead of 9.9k.

Two rules the scoreboard cannot hold by itself are read back from `picks`, both normally empty: windows other than ALL
leave out a decided pick with no gradedAt (taken back out through `picks_userId_gradedAt_idx` at gradedAt IS NULL), and
`zeroOddsWinFlags` needs the units' signs of zero-odds wins (read for a row only when it has one).

Still on `picks` (they need picks in order or are small): streak panels, Falling off, Most Consistent, Best / Worst last
20's newest 20 picks, sparklines, units charts, recent picks, the capper page's series, Unique Picks momentum.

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

A `TRUNCATE picks` or a session that disables triggers would bypass it. The nightly check (`/api/cron/scoreboard-check`,
08:30 UTC = 3:30 am Eastern, `checkAndRepairScoreboard` in `server/data/capper-day-records.ts`) recounts from `picks`
with `findScoreboardDrift`, read-only and without a lock (about 6 s and 12k pages on prod, numbers only). Most nights it
finds nothing and only deletes all-zero rows. When it finds drift it repairs it in one transaction holding a SHARE lock
on `picks` (pick writes wait a few seconds): every row set to the recount, rows the recount lacks deleted. A run that
found drift is logged as a WARNING in the ops console's Crons tab even though it repaired it, because drift means some
write reached `picks` without the triggers. When season archiving lands, archived days have no picks to recount, so the
check must skip them first or it would delete their rows.

## Columns

- **Game day** (Eastern day of `gameTime`): `picks` (any status), `graded` (gradedAt set), `wins`, `losses`, `pushes`,
  `unitsWon` (WIN profit, odds 0 left out, the WIN_UNITS float8 value rounded to 9 places), `unitsLost`, `unitsRisked`,
  `zeroOddsWins`, and for the Parlay Generator's scoring `pricedWins`, `pricedLosses`, `breakEvenSum` (real-price-sql.ts).
- **Posted day** (Eastern day of `datePosted`): `postedPicks`, `postedWins`, `postedLosses`, `postedPushes`,
  `postedUnitsWon`, `postedUnitsLost` - Most Active, Biggest Winners and the weekly "posted" counts.

Units are `NUMERIC(18,9)`: adding a pick and taking it back out returns a row exactly to its old value. Today's SQL sums
float8 in pick order, so a scoreboard total can differ from it in the 9th decimal place; displayed values round to 2.

No foreign keys on purpose: a capper / account delete cascades to `picks`, whose delete trigger writes here. Rows whose
counters all reach 0 stay until the nightly check deletes them; readers sum, so they add nothing.

## Cost (prod, 2026-12-21)

About 55,200 rows (~10 MB heap, ~5 MB primary key) for 74,800 picks. Each pick write adds two upserts: about 0.1 ms per
pick measured locally (an 8,000-pick copy 1.1 s vs 0.28 s without). The migration locks `picks` writes while it fills
the table (a few seconds).
