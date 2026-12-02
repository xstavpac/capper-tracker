# DB Monitor (admin ops console)

`/admin/db-monitor`: pg_stat_statements on the admin page, to spot runaway
queries while using the site. First tab of the `/admin` ops console.

## Gate

`admin_ops_console` feature flag (migration
`20261019120000_add_admin_ops_console_flag`: OFF globally, overrides for the two
admin accounts). `src/server/admin-gate.ts` is the only place that checks it:

- `requireAdminOpsPage()` in `admin/layout.tsx` **and** every page under it (a
  layout isn't re-rendered on every child navigation, so it can't be the only
  guard). Non-admins get a 404.
- `requireAdminOpsAction()` as the first statement of every admin server action.

`db-monitor-acceptance-test.ts` pins both by reading the source.

## Cost

One monitor statement per page load (`loadDbMonitorSnapshot`), plus the gate's
flag read. No cache (a cached copy is someone else's minute), no polling. It
returns at most 45 candidate statement texts (`CANDIDATE_POOL`), a few KB each, and runs
under `SET LOCAL work_mem = '32MB'` so the text tuplestore stays in memory (at prod's 2 MB
work_mem the read wrote ~10 MB of temp per call, 2026-12-01).

## What it shows

- Statements in this database whose text names a public table (bare or
  `public.`-qualified, not `auth.users`), top 30 by estimated bytes (default) or by
  `rows` (`?sort=rows`). SQL ranks a 45-statement pool with the same column widths;
  `buildMonitorView` re-ranks it exactly (label widths included) and keeps 30.
- Per row: bytes per row and estimated bytes. Row width (`rowBytesFor`) is the sum of
  the measured prod widths (`COLUMN_BYTES`, avg text length per column, measured
  2026-12-01) of the columns the result list names; a label's own `rowBytes` for raw SQL
  over CTEs; 0 for a write without RETURNING; 8 for a Prisma count().
- **Wide column** marker on a statement that sends back `odds_snapshots.data` (~281 KB a
  row), a `game_results.*Json` column or `parlay_generator_runs.detail`. A marker, not a
  red flag: some of these are wide by design.
- Text from the outermost FROM onward; a `WITH` / DML statement whole. Comments
  and the `"public".` prefix dropped.
- Header: time since `stats_reset`, total rows over every statement in the
  database, `dealloc` (evictions, which make totals undercount), and
  rows x measured row width over the top list, labelled an estimate.
- **Reset stats**: `pg_stat_statements_reset()` with its defaults, so the whole
  server, every role. It also clears Supabase's Query Performance view.
- **Copy for Claude**: the same data as plain text, plus queryid and bytes per row on
  each statement, the top 10 by estimated bytes, the window end (when the counters were
  read) and the deployed commit (`VERCEL_GIT_COMMIT_SHA`). pg_stat_statements has no
  app user ids or parameter values, and `redactLiterals` masks anything that
  looks like one.

## Labels and red flags

Fingerprints in `src/lib/db-monitor.ts` (`STATEMENT_LABELS`), each taken from the
statement its code path really sends: query-log captures against the local DB,
stored in `src/lib/db-monitor-fixtures.ts`. Re-capture rather than hand-edit.

Every statement in the 2026-10-19 prod top 30 has a label, named for the code
path that sends it (each label's `source` says which). Three of them -
grade-picks' and refresh-scores' upserts into `game_results`,
`nfl_team_stat_snapshots` and `team_tendency_snapshots` - need live feeds to
run, so their fixture text is production's own pg_stat_statements entry; the
rest were captured locally with writes rolled back. The egress-plan reads
(2026-10-20, `scripts/db-monitor-capture/capture-ops.mts`) added labels for the
roster tables (`Roster cache`, `Roster refresh diff`, `NFL roster names`), the
capper name scan, and the batched `Tendency history (batch)` read; `Capper
roster` dropped "(full row)" since #297 narrowed it. The two whole-table roster
reads both select the row id; they are told apart by column order (the refresh's
diff read names the player id second).

Expected-heavy reads: refresh-scores reads three things in full once a day on
purpose - `Odds for tendencies`, `Game observations (model)` and
`Decay-delta persisted ids` - and the refresh-rosters cron reads each roster
table in full (`Roster refresh diff`). Up to `EXPECTED_HEAVY_MAX_AVG_ROWS` (5,000) avg
rows/call they show "expected (daily cron, full history)" instead of a row
threshold flag; above it they flag. Drop the allowance if those reads get
bounded. Both numbers live in `src/lib/admin-thresholds.ts`, with every other
ops-console threshold.

Red flags:

| Code | Rule |
|---|---|
| RETIRED_A | full-row picks, `userId =` + `capperId IN (`, no gameTime bound (fetchPicksByCapper, #130) |
| RETIRED_B | `picks LEFT JOIN sports` filtered on the joined sport's `name`, no gameTime bound (raw panel, #128) |
| RETIRED_C | picks whose WHERE is `userId =` **alone**, ORDER BY gameTime, no bound, no LIMIT (getPickRowsForStats, #142) |
| UNLABELED_FULL_ROW | no label, and the SELECT list names at least `PICK_COLUMN_COUNT - 3` picks columns |
| ROW_THRESHOLD | avg rows/call above `?threshold=` (default 500); an expected-heavy label instead above its 5,000 ceiling |

C is narrower than "userId + ORDER BY gameTime, no bound or LIMIT" on purpose:
capper comparison also fits that, but it is scoped to one capper by design. Its
size shows up through the row threshold instead.

## Proposed, not built: hourly snapshot cron

For per-hour trends. Goes in with the rest of the ops console work.

- `/api/cron/db-stats-snapshot`, hourly, `CRON_SECRET` like the other crons
  (grade-picks already runs every 15 minutes, so the plan allows hourly).
- Tables (one migration, its own prod-migration approval):
  - `db_stat_snapshots(capturedAt, queryid, calls, rows, totalExecMs)`: the
    top 30 per run;
  - `db_stat_statements(queryid PK, label, tailText, firstSeenAt)`: written
    only when a queryid is new.
- Per-hour figures are the differences between consecutive snapshots of a
  queryid; a negative difference means a reset in between and is dropped.
- Keep 14 days (about 30 x 24 x 14 = 10k rows); prune in the same cron.

Egress estimate:

- Each run reads 30 rows of counters, about 3 KB (no text after a queryid's
  first sighting), so 24 runs/day x 30 days x 3 KB = about 2-3 MB a month.
- Writes are ingress, not egress.
- Viewing 14 days of trends reads up to about 10k small rows, roughly 0.8 MB per
  view, or a few KB if the page groups by day in SQL.

## Daily query snapshots (built; supersedes the hourly proposal above)

pg_stat_statements only has totals since the last reset, so after a spike there was no
way to say which query did it. `/api/cron/db-stats-snapshot` (daily 08:15 UTC, 3:15 am
Eastern; `CRON_SECRET` like the other crons; shows on the Crons tab) keeps a per-day
delta for a short list of queries.

- Tracked: `TRACKED_QUERIES` in `src/lib/query-stat-snapshots.ts` - Board window
  (`boardPicksInWindow`), Capper names (pick-dedup), Capper roster, the three Heavy
  Consensus reads (rate, stored ids, history), and the two recent-swings reads. The
  first six reuse the monitor labels above, and so does the stored-lines read since
  2026-12-01 (its own fingerprint required `'id'`, but production stores `g.elem->>$6`,
  so its daily row was always 0); the scores read matches its own statement opening.
  Add a query by adding an entry.
- Tables (migration `20261110120000_add_query_stat_snapshots`, additive, RLS on):
  `query_stat_baselines(queryid PK, label, calls, rows)` - last-seen cumulative
  counters; `query_stat_daily(date, label, calls, rows, avgRows, statsReset)` - one
  row per tracked label per UTC day, zeros included, kept 90 days.
- Delta: current minus baseline, per queryid, summed per label (a label can be several
  queryids: IN-list lengths). First run ever writes baselines only. A queryid whose
  counter is lower than its baseline means the stats were reset: no negative delta; the
  post-reset counters count and the day is marked `statsReset`. A queryid with no
  baseline on a later run counts in full. Baselines whose statement vanished are
  deleted. A second run on the same UTC day adds to that day's row.
- Scope: every statement naming a public table (the monitor's regex), not only the
  tracked tables, so the ops console's red dot can judge any statement from its baseline.
- Baseline label (`baselineLabelFor`): the tracked label, else the monitor label, else
  `(unlabeled v1)`. Statement text is read only for a queryid with no baseline, a NULL
  label (written before 2026-12-01: classified once, ~6 MB of text on the first run) or an
  older `(unlabeled vN)` mark; a labelled baseline keeps its label.
- Only baselines whose counters or label changed are written (every one was rewritten
  each run, ~3.9k rows a day).
- Page: "Daily trend, tracked queries" under the statement table (sparkline of rows/day,
  totals, peak day, day-by-day table), and the same data appended to **Copy for Claude**.
- Resets: nothing here touches reset behavior; Reset stats on the page still works and
  the next snapshot shows it as a `(reset)` day.

Egress: a run reads about 4-5k counter rows (~30 bytes each, ~150 KB) plus texts for
queryids that need labelling only, and writes the changed baselines and 8 daily rows. The page adds
one read of at most 8 x 30 small rows (~10 KB). Nothing else changes.
