# Cache-invalidation contract

## What is cached

Two per-user read surfaces are wrapped in `unstable_cache` (via
`cachedByTag` in `src/server/data/cached.ts`). Both are **invalidated by the
same tag**, `cacheKeys.dashboard(userId)` from `src/lib/cache-keys.ts`:

| Surface | Function | Cache key | Tag | TTL |
|---|---|---|---|---|
| Dashboard summary | `getDashboardSummary(userId)` (`stats.ts`) | `cacheKeys.dashboard(userId)` | `cacheKeys.dashboard(userId)` | 60 s |
| Dashboard capper panels | `getCapperPanels(userId, filter?)` (`capper-panels.ts`) | `capperPanelsCacheKey(userId, filter)` (per user **and** per filter) | `cacheKeys.dashboard(userId)` | 60 s |
| /live category panel ranking rows | `queryCategoryPanel` inside `getSportCategoryPanelData(userId, sportName)` (`pick-aggregates-cappers-adapter.ts`) | `cacheKeys.sportCategoryPanel(userId, sportName)` | `cacheKeys.dashboard(userId)` | 600 s (backstop for `scripts/backfill-pick-category.ts` and hand-run SQL, which have no Next context) |

Both compute **only from `prisma.pick` rows** for that user, plus the capper
roster for `getCapperPanels` (name, colorTag, and `isFavorite`, which orders
ties). They contain **no parlay/leg data** - `/picks` renders parlays as a
plain list (`getParlaysForUser`), uncached and outside this contract entirely.

`cachedByTag` identifies a cache entry by its `key` string (Next also keys on
the callback's source text, which is identical for every user/filter), so
anything that changes the result - user, sport filter, category filter - must
be in the key. `getCapperPanels` therefore uses its own per-filter key and
attaches the shared dashboard tag through `cachedByTag`'s `tags` argument. Its
only real caller (`/dashboard`) passes no filter.

(There used to be another surface here, Reports/`getReportsData` - removed
along with the `/reports` page. Any new surface that is invalidated by exactly
the same mutations can join the `dashboard` tag as `getCapperPanels` does;
one with different invalidation triggers needs its own tag.)

## Stats pages (Dec 21 2026)

The slow per-user stats statements - the dashboard summary (`getDashboardSummary`), the dashboard capper panels
(`getCapperPanels`), the /cappers bundle (`loadCappersPageBundle`) and the capper detail bundle (`getCapperPageData`) -
are tagged `cacheKeys.statsPages(userId)`, **not** `cacheKeys.dashboard(userId)`. On the free Supabase server each of
these takes 1-4 s when its rows have been pushed out of memory, and the dashboard tag is busted by every grading pass,
every Telegram batch and every import (100+ times a day), so nearly every page load after a change waited on them.

- **The user's own edits** clear them: `revalidateUserStatsPages(userId)`, called from `revalidatePickStats` in
  `server/actions/picks.ts` (P1, P3, P7) and `server/actions/cappers.ts` (P4, P5, P5b, P6), and from
  `updateLegStatusAction` (a hand-set MLP leg). The next load recomputes and shows the change.
- **Background changes** (P8 grading, page-view grading, P2 and every other import path, recipient copies, review
  approvals, the private-client history copy) do **not** clear them. Their 60 s TTL does the work: past it,
  `unstable_cache` serves the last numbers at once and rebuilds in the background (`waitUntil`), so the page never
  waits, and the numbers catch up within about a minute (one load behind at most).
- **A cap on how old a shown copy may be (Dec 28 2026):** `unstable_cache` has no limit on the age of an expired entry
  it serves, so after a quiet night the first Dashboard load showed hours-old numbers (175 pending; 7 after one
  refresh). These four reads pass `{ maxStaleSeconds: STATS_PAGES_MAX_STALE_SECONDS }` (300 s, `stats.ts`) to
  `cachedByTag`: a copy up to 5 minutes old is shown at once as above; an older one is not shown - the visit waits for
  the rebuild that stale hit already started (joined, so no extra read) and shows current numbers. The entries are
  stored stamped with their read time under their own key part (`#stamped`). `cached-max-stale-acceptance-test.ts`.
- Everything else under the dashboard tag (the per-user pick reads, the /live category panel) is unchanged and still
  cleared by every write, so /picks and the Live tab stay current.

`stats-pages-invalidation-acceptance-test.ts` holds both sides.

## Imports and page paths (Dec 23 2026)

No import path calls `revalidatePath("/dashboard")` or `revalidatePath("/cappers")`: not `importPicksForUser`
(`bulk-import-core.ts`, which every catalog import and every bot / Telegram batch goes through), not `mlp-import.ts`,
not `bulkImportParlaysAction` (`bulk-picks.ts`). In Next 14, `revalidatePath(p)` is `revalidateTag("_N_T_" + p)`,
and every `unstable_cache` read made while rendering URL `p` carries that implicit tag as a soft tag. So one call
turned every cached read on the next render of that page (the stats-page bundles above and the layout's reads) into
a blocking rebuild: on Dec 22 each slow /dashboard load (3.4-4.1 s) came 4-19 minutes after an import, while capper
detail pages (URL `/cappers/<id>`, untouched by `revalidatePath("/cappers")`) stayed near 0.1 s. Imports already clear
what must be current (the dashboard tag, the roster, the pulse); the stats pages catch up through their TTL as above.
The user's own edits in `picks.ts`, `cappers.ts` and `parlays.ts` keep their `revalidatePath` calls.
`stats-pages-invalidation-acceptance-test.ts` (group E) holds this.

## The rule

`revalidatePath` does **not** reliably evict `unstable_cache` entries. Every
code path that mutates a user's `Pick` rows must call, for that user:

```ts
revalidateTag(cacheKeys.dashboard(userId));
```

The `stats` server actions do this through the shared `revalidatePickStats(userId)`
helper (`server/actions/picks.ts`, `server/actions/cappers.ts`). The 60 s TTL
is a backstop only; every path below tags. (On-view grading used to be the
exception: it ran during render, where `revalidateTag` throws. It now runs in
a server action after paint - see P9.)

Tag correctness is by construction: the string passed to `revalidateTag` and
the string the cache registers are the same `cacheKeys.*(userId)` call.

## Pick mutation paths

| # | Path | Write | Dashboard invalidation |
|---|------|-------|-------------------------|
| P1 | `createPickAction` → `createPick` → `createPicksWithEntitlementCheck` (`tx.pick.create`) | 1 pick | ✅ `revalidatePickStats(user.id)` in the action |
| P2 | `bulkImportPicksAction` → `createPicksWithEntitlementCheck` (`tx.pick.create` ×N) | N picks | ✅ inline `revalidateTag` for both, after the create |
| P3 | `updatePickStatusAction` → `updatePickStatus` (`pick.update`) — manual grade / any status edit; there is no field-level pick edit | 1 pick | ✅ `revalidatePickStats(user.id)` in the action |
| P4 | `mergeCappersAction` → `mergeCappers` (`pick.updateMany`, reassign `capperId`) | N picks | ✅ `revalidatePickStats(user.id)` in the action |
| P5 | `renameCapperAction` → `renameCapper` (`capper.name`) | 0 picks (capper row) | ✅ `revalidatePickStats(user.id)` — the name shows in the dashboard recent-picks list and the capper panels |
| P5b | `toggleFavoriteCapperAction` → `toggleFavoriteCapper` (`capper.isFavorite`) | 0 picks (capper row) | ✅ `revalidatePickStats(user.id)` — favorites sort first in the roster, which breaks ties between equally-ranked cappers in the capper panels |
| P6 | `deleteCapperAction` → `deleteCapper` (`capper.delete` → `Pick.onDelete: Cascade`) | N picks deleted | ✅ `revalidatePickStats(user.id)` in the action |
| **P7** | **`deletePickAction` → `deletePick` (`pick.deleteMany { id, userId }`)** | **1 pick deleted** | **✅ `revalidatePickStats(user.id)` in the action** |
| P8 | Cron `GET /api/cron/grade-picks` → `gradeAllPendingPicks` + `regradeAllFuzzyMatchedPicks` (`pick.update` ×N, all users) | N picks | ✅ one batch per run through grading.ts's `invalidateGradedUserCaches` (picks + dashboard per distinct changed user) — only users whose pick status actually changed, never a global flush |
| P9 | On-view grading: `/picks` + `/live/[gameId]` mount `GradeDuePicks` when a loaded pending pick's game is over (`lib/gradeable-picks.ts`) → `gradeDuePicksAction` → `gradeUserPagePicks` → `gradePendingPicks` | few picks | ✅ `revalidateTag` in the action, only when a status actually changed. Not part of the render any more. |
| P10 | `prisma/seed-dev.ts` (`pick.deleteMany` + `pick.create`) | — | N/A — local dev script, never prod, no running server |
| P11 | `.scratch-reinsert-recovery.mjs` (`pick.createMany`) | — | N/A — historical one-off operator script |

## Leg / ParlayBet mutation paths

Neither `getDashboardSummary` nor `getCapperPanels` reads Leg/ParlayBet rows,
so **none of these need `revalidateTag`**. They use `revalidatePath("/picks", "/dashboard")` to
refresh the parlay list itself, which is uncached.

| # | Path | Write | Notes |
|---|------|-------|-------|
| L1 | `createParlayAction` → `createParlayBet` (`parlayBet.create` + nested `leg`) | parlay + legs | `revalidatePath` only |
| L2 | `updateLegStatusAction` → `updateLegStatus` (`leg.update`) + `recomputeParlayBetStatus` | 1 leg, maybe parlay | `revalidatePath` only |
| L3 | Cron → `gradeAllPendingLegs` / `regradeAllFuzzyMatchedLegs` (`leg.update` ×N) + parent recompute | N legs | no revalidation (cron) |
| L4 | `recomputeParlayBetStatus` (`parlayBet.updateMany`) | 1 parlay | only ever called from L2 / L3 |
| **L5** | **`deleteParlayAction` → `deleteParlayBet` (`parlayBet.deleteMany { id, userId }`, legs cascade via `Leg.onDelete: Cascade`)** | **1 parlay + N legs deleted** | **`revalidatePath("/picks", "/dashboard")` only — no `revalidateTag`. Individual legs are never deletable on their own: a parlay's stake and effective payout are defined by its original leg set and `legIndex` is a unique key assigned once at creation, so removing one leg leaves a malformed bet. The fix for a mis-entered parlay is to delete the whole thing.** |

## Delete scoping

`deletePick` and `deleteParlayBet` filter by **`id` + `userId` only** - never
a name or other text match (standing project rule after a text-`where`
`deleteMany` once ran against production). Each is a single `deleteMany`, so
a row that isn't the caller's simply matches nothing; `count === 0` throws an
opaque "not found" either way. Covered by
`src/server/data/delete-scoping-acceptance-test.ts`.

## The Picks Pulse rows (their own tag)

`getLivePulseRows(userId, dayKey)` (`server/data/live-pulse-rows.ts`) holds the Live tab's Picks Pulse chart rows -
the user's picks on one slate day, all sports, as live-portfolio rows - in the Data Cache under
`cacheKeys.livePulseRows(userId, dayKey)`, TAGGED `cacheKeys.livePulseTag(userId, dayKey)` (per user + slate day),
**TTL 15 min** as the backstop. It is **not** on the dashboard tag.

**Grading busts it** (since the chart card moved into the Live page): P8 cron (every user in `changedUserIds`), P9
page-view grading (`gradeDuePicksAction`, and the ingest-review action's grade-if-started), a manual WIN / LOSS /
PUSH in P3 (and the copies it carries to), and a manual MLP leg grade (`updateLegStatusAction`). The card's status
panel counts Winning / Losing / Pending / Awaiting grade / "graded today" from the rows' stored status
(`computeLivePortfolio`), so a stale PENDING row on a game already graded would read "Awaiting grade" on /live while
/picks shows it graded. A bust costs no read: the next Live load re-reads the one small statement it would have read
at the TTL anyway, and only for a user whose picks were graded.

It is also busted when the day's pick SET (or a pick's pricing) changes. Everything goes through
`revalidateLivePulse(userId, gameTimes?)` / `revalidateLivePulseAfterGrading(userIds)`
(`server/data/live-pulse-invalidation.ts`). It busts the *current* slate day's tag (`easternDefaultDayKey(now)`, the
day the page reads) and, given game times, only when one of the written picks is on that day. A caller that doesn't
know the picks' times (deletes, grading passes) busts unconditionally.

| Path | Write | Pulse bust |
|---|---|---|
| `createPickAction` (P1) | 1 pick | ✅ `src/server/actions/picks.ts:95`, if on today's slate |
| `updatePickStatusAction` (P3): cancel, un-cancel, manual WIN / LOSS / PUSH | 1 pick | ✅ `src/server/actions/picks.ts`, when `statusChangeAltersPulse(previous, next)` (the status actually changed), if on today's slate |
| ... carried to recipients' pending copies | N copies | ✅ `src/server/actions/picks.ts`, per recipient |
| `deletePickAction` (P7) | 1 pick deleted | ✅ `src/server/actions/picks.ts:150`, unconditional |
| `deleteCapperAction` (P6, picks cascade) | N picks deleted | ✅ `src/server/actions/cappers.ts:139`, when the capper had picks |
| `importPicksForUser` (P2: bulk, catalog, Telegram, bot API) | N picks | ✅ `src/server/data/bulk-import-core.ts:1181`, when any created pick is on today's slate |
| `resolveReviewItem` (ingest-review approval) | 1 pick | ✅ `src/server/data/ingest-review.ts:213` |
| `fanOutImportedPicks` (recipient copy creation) | N copies, per recipient | ✅ `src/server/data/pick-recipients.ts:71` |
| `mergeCappersAction` (P4) | `capperId` only | N/A: the Pulse reads no capper field |
| Grading: P8 cron (`grade-picks/route.ts`) | status, N users | ✅ `revalidateLivePulseAfterGrading(changedUserIds)` |
| Grading: P9 `gradeDuePicksAction`, ingest-review grade-if-started | status | ✅ `revalidateLivePulse(userId)` when anything was graded |
| Manual MLP leg grade (`updateLegStatusAction`) | the re-settled pick (+ copies) | ✅ `revalidateLivePulseAfterGrading(changedUserIds)` || Edits to line / odds / units / team / market | - | There is no such path: a pick's fields are never edited after insert (P3 note). If one is added, it must call `revalidateLivePulse` |
| `deleteRecipientCopiesById` (admin cleanup, no runtime caller), `scripts/` backfills (`backfill-ml-side` rewrites `pickedSide`) | - | No Next context: the 15 min TTL |

`live-pulse-invalidation-acceptance-test.ts` enforces this: every grading action above busts, the cached read is not
on the dashboard tag, every set-change function busts, the manual-status bust fires on any real change, and every
source file that writes picks is classified.

## The capper roster (its own tag)

`getCapperRoster(userId)` (`server/data/capper-roster.ts`; `getCappersForUser` is the same thing) holds the
user's cappers - `id`, `name`, `colorTag`, `isFavorite`, favorites first then by name - in the Data Cache
under `cacheKeys.cappersRoster(userId)`, TTL **24 h** as a backstop only (every runtime writer busts it; the TTL only
covers hand-run SQL, see below). It has **its own tag, not the dashboard one**: the dashboard tag is also busted by
every pick write and grading pass, none of which touch the roster.

**Writers outside the app server.** `scripts/capper-cleanup.ts` never writes; it emits SQL that a person runs in the
Supabase SQL editor (merges, renames-by-merge, deletes). That SQL cannot reach the Data Cache, so after running it the
affected users' rosters can be stale for up to 24 h. Clear them right after: Vercel's cache invalidation by tag
(`cappers-roster:<userId>`, plus `picks:<userId>` and `dashboard:<userId>` because picks moved between cappers) for
each account the script touched. `scripts/t2-harness/*` and `prisma/seed-dev.ts` write only to local databases.

Every runtime path that changes a capper must call `revalidateCapperRoster(userId)` after the write commits:

| Path | Write | Roster invalidation |
|---|---|---|
| `createCapperAction` → `createCapper` → `findOrCreateCapper` (raw INSERT) | 1 capper | ✅ `revalidatePickStats` |
| `mergeCappersAction` → `mergeCappers` (`capper.delete`) | 1 capper deleted | ✅ `revalidatePickStats` |
| `renameCapperAction` → `renameCapper` (`capper.updateMany`) | name | ✅ `revalidatePickStats` |
| `deleteCapperAction` → `deleteCapper` (`capper.deleteMany`) | 1 capper deleted | ✅ `revalidatePickStats` |
| `toggleFavoriteCapperAction` → `toggleFavoriteCapper` (`capper.update`) | `isFavorite` | ✅ `revalidatePickStats` |
| `bulkImportPicksAction` / catalog / Telegram import → `importPicksForUser` → `insertPicksDeduped` → `resolveImportRefs` → `findOrCreateCapper` | N cappers | ✅ inline, after the transaction, **only if `cappersAdded > 0`** |
| `bulkImportParlaysAction` → `resolveOrCreateCapperId` → `findOrCreateCapper` | N cappers | ✅ inline, after the loop, **only if the roster list grew** |
| `resolveReviewItem` (approve an ingest-review item) → `insertPicksDeduped` | N cappers | ✅ inline, **only if `cappersAdded > 0`** |
| `fanOutImportedPicks` (recipient copies) → `insertPicksDeduped` | N cappers, per recipient | ✅ per recipient, **only if that delivery's `cappersAdded > 0`** |
| `createPickAction` → `createPick` → `insertPicksDeduped` | none (the manual form names an existing capper) | N/A |
| `prisma/seed-dev.ts`, `scripts/` | — | N/A — local dev / one-off operator scripts |

**Imports revalidate only when they add a capper.** The roster holds `id`, `name`, `colorTag`, `isFavorite`, and an
import changes none of those on an existing capper, so busting after every import only forced a refill. The signal is
`cappersAdded`: how many cappers `resolveOrCreateCapperId` pushed onto the roster list the import started from
(`insertPicksDeduped` returns it on a successful insert; the parlay import compares the list's length). It counts list
growth, not rows created: a capper a concurrent request created first and this import merely found is just as
missing from the cached roster. A refused or rolled-back import creates no capper and reports none. The explicit
capper actions (create, rename, merge, delete, favourite) always change the roster and stay unconditional. Dashboard
tag busts after imports are unchanged (picks changed).

`capper-roster-guard-acceptance-test.ts` enforces this table: a source file that calls a capper writer
without being registered there, or a registered action that writes without busting the roster, fails.

The import and find-or-create **write paths do not read the cached roster**: they read it inside their own
transaction, once per action (the pick import's one scan is `insertPicksDeduped`'s, handed on to
`resolveImportRefs` and `findOrCreateCapper`; the parlay import reads once itself). A stale roster there
would create a duplicate capper.

## Per-user pick reads (picks:&lt;userId&gt; + dashboard:&lt;userId&gt;)

`server/data/user-pick-caches.ts` (`cachedUserPickRead`) holds six per-user reads built from the user's pick rows,
each keyed by a `cacheKeys.*` key that holds the userId (a key without it is refused), TTL **300 s** (the 5-min
live cron; the backstop for scripts and hand-run SQL):

| Read | Key | Notes |
|---|---|---|
| Board window (`boardPicksInWindow`, picks.ts: /live board, game detail, Parlay slip) | `boardWindow(userId, sportId, bucketFrom, bucketTo)` | The window `[min start - 6 h, max start + 6 h]` widened to 5-min boundaries, so the key comes from the cards' start times only (never "now"); rows cut back to the exact window in memory. Plus React `cache()` per request. |
| /picks list (`getFilteredPicksForUser`) | `picksList(userId, capper\|sport\|status\|startKey\|endKey)` | Eastern day keys. |
| /picks summary (`getPicksSummary`) | `picksSummary(userId, same)` | |
| Capper all-time records (`getCapperAllTimeRecords`) | `capperAllTimeRecords(userId, digest of the sorted ids)` | Cached as pairs; a new Map per call. |
| At a glance (`getDayWinnersAndLosers`) | `picksGlance(userId, startKey, endKey)` | Reads capper names and isTest too. |
| Day consensus (`getDayConsensus`) | `picksConsensus(userId, startKey, endKey)` | Cached as pairs. |

**The board window and the /picks list are OFF by default** (`dataCacheBigPickReads()`, env
`DATA_CACHE_BIG_PICK_READS=1` turns them on): at ~83 KB and ~185 KB an entry, each Data Cache miss costs about 6x
the Supabase egress of the same bytes and a hit about 0.6x, so they only pay above ~94% hits. Off, they read Postgres
directly (the board deduped per request with React `cache()`); their keys, tags, busts and tests stay so they can be
turned on without rework. The other four are always on.

The Data Cache stores JSON: each read turns its Date columns back into Dates (`reviveDates`). Not cached:
`getMostBacked` (filters on `gameTime > now`), `getParlaysForUser`, `getFinalScoresForPicks` (shared game rows),
MLP legs, and every write path's own reads (the import roster scan, capper-name decisions, the entitlement
`FOR UPDATE`).

**Tags.** Every entry carries `picks:<userId>` AND `dashboard:<userId>`. Every pick write, capper write and grading pass
busts `dashboard:<userId>` (the tables above), so each clears these entries too. `revalidateUserPickCaches(userIds)`
(`server/data/pick-cache-invalidation.ts`) busts both tags once per distinct user; batch callers pass the run's distinct
users once. The ev-check cron busts `picks:<userId>` ALONE (`revalidatePicksTagOnly`): the +EV badge columns are in
the board and /picks rows, in no dashboard entry.

| Write path | Busts |
|---|---|
| Pick create / status edit / delete (`actions/picks.ts`), and the recipients' copies a manual grade carries to | picks + dashboard (`revalidatePickStats` → `revalidateUserPickCaches`), per user |
| Imports through `importPicksForUser` (bulk, catalog, Telegram, bot API, screenshot drop), MLP import, review-queue approval, parlay import | dashboard (`revalidateTag(cacheKeys.dashboard(..))`, clears these entries) |
| Recipient copies (`fanOutImportedPicks`), recipient-copy cleanup delete | picks + dashboard, per recipient |
| Capper create / rename / favorite / merge / delete (`actions/cappers.ts`) | picks + dashboard + roster |
| Grading: grade-picks cron | picks + dashboard, ONE batch per run over the distinct changed users: grading.ts's hook `invalidateGradedUserCaches(results.map(r => r.changedUserIds))` (every sport, pick and MLP-leg passes) |
| Grading: page-view (`gradeDuePicksAction`), ingest-review grade-if-started, manual MLP leg grade | picks + dashboard |
| ev-check cron | picks only, once per run, only users whose VISIBLE badge changed (appears, disappears, state, number, struck number, tooltip lines; never the checked-at time alone). A write that would change no stored value is skipped. |
| `pick-unique-key.ts` (uniqueKey) | none: in no cached read |
| Backfill scripts, hand-run SQL | none (no Next context): the 300 s TTL |

`pick-cache-invalidation-guard-acceptance-test.ts` enforces this table (and fails on an unclassified pick or capper
writer); `user-pick-caches-acceptance-test.ts` tests the keys, tags, isolation and JSON revival against a simulated
Data Cache; `user-pick-caches-db-parity-acceptance-test.ts` checks every cached read equals its direct read.

## My Parlays tickets (their own tag)

`getMyParlays` (server/data/my-parlays.ts) caches the user's saved tickets and their legs under
`cacheKeys.myParlaysRows(userId)`, tagged `cacheKeys.myParlaysTag(userId)` = `my-parlays:${userId}`, TTL 1 hour as a
backstop. A ticket's contents never change after it is saved, so the tag is busted by exactly two writes:

- `saveSentParlayAction` (the "Open FanDuel" tap) - `revalidateMyParlays(userId)` after the insert.
- `deleteSentParlayAction` (× "Didn't place it") - only when a row was deleted.

Grading never busts it. Leg statuses are not in the cached entry: a leg that takes its pick's grade is read by
`getLegPickStatuses` (`SELECT id, status FROM picks WHERE id IN (...)`, uncached, owner-scoped) on each load. A pick
deleted later leaves the leg with `pickId` null through `ON DELETE SET NULL` without busting the tag; the cached entry
can show the old pick id until the next save / delete / TTL, and its status read then finds no row, which reads as
"not graded yet" - the same answer a fresh read gives.
