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
| P8 | Cron `GET /api/cron/grade-picks` → `gradeAllPendingPicks` + `regradeAllFuzzyMatchedPicks` (`pick.update` ×N, all users) | N picks | ✅ per-`changedUserId` `revalidateTag` loop in the route — only users whose pick status actually changed, never a global flush |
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

`getLivePulseRows(userId, dayKey)` (`server/data/live-pulse-rows.ts`) holds the Live tab banner's Picks Pulse rows -
the user's picks on one slate day, all sports, as live-portfolio rows - in the Data Cache under
`cacheKeys.livePulseRows(userId, dayKey)`, TAGGED `cacheKeys.livePulseTag(userId, dayKey)` (per user + slate day),
**TTL 15 min** as the backstop. It is **not** on the dashboard tag.

**Grading does not bust it** (P8 cron, P9 page-view grading, and a manual WIN / LOSS / PUSH in P3). The Pulse
line and its winning / losing / pending counts come from `computeLivePortfolio` (`lib/live-portfolio.ts`), which
settles a PENDING pick on the live feed's score itself (live: `provisionalOutcome`; final: `settleOutcome`,
counted as "awaiting grade"). A stored grade only swaps that provisional value for the official one. Where the
two differ - checked against `computeLivePortfolio`:

- **Markets the browser cannot settle** (`liveSettleSpec` / `settleOutcome` null: player props, unsupported
  segments, an NCAAB period it doesn't grade) count 0 while PENDING. Once graded the official net counts. With
  a stale PENDING row, that net shows up within the 15 min TTL instead of at the next render.
- **No feed match** (a league the feed doesn't carry, a game that dropped off the feed): the pick reads Pending
  (0) until the TTL brings in its grade.
- **A manual grade that disagrees with the score** (a user's override): shows after the TTL.
- The pills (winning / losing / pending) never count graded picks, so a stale PENDING row on a final game moves
  from "awaiting grade" (not a pill) to "settled" (not a pill): no pill changes.

None of the columns grading writes (`status`, `gradedAt`, `gradedViaFuzzyMatch`) is needed for the line on a
market the browser settles. The gaps above are bounded by the 15 min TTL.

**Busted only when the day's pick SET (or a pick's pricing) changes**, through `revalidateLivePulse(userId,
gameTimes?)` (`server/data/live-pulse-invalidation.ts`). It busts the *current* slate day's tag
(`easternDefaultDayKey(now)`, the day the page reads) and only when one of the written picks is on that day. A
caller that doesn't know the picks' times (deletes) busts unconditionally.

| Path | Write | Pulse bust |
|---|---|---|
| `createPickAction` (P1) | 1 pick | ✅ `src/server/actions/picks.ts:95`, if on today's slate |
| `updatePickStatusAction` (P3): cancel or un-cancel | 1 pick | ✅ `src/server/actions/picks.ts:124`, only when `statusChangeAltersPulseSet(previous, next)` (to or from CANCELLED). A manual WIN / LOSS / PUSH is grading: no bust |
| ... cancel carried to recipients' pending copies | N copies | ✅ `src/server/actions/picks.ts:125`, per recipient, when the new status is CANCELLED |
| `deletePickAction` (P7) | 1 pick deleted | ✅ `src/server/actions/picks.ts:150`, unconditional |
| `deleteCapperAction` (P6, picks cascade) | N picks deleted | ✅ `src/server/actions/cappers.ts:139`, when the capper had picks |
| `importPicksForUser` (P2: bulk, catalog, Telegram, bot API) | N picks | ✅ `src/server/data/bulk-import-core.ts:1181`, when any created pick is on today's slate |
| `resolveReviewItem` (ingest-review approval) | 1 pick | ✅ `src/server/data/ingest-review.ts:213` |
| `fanOutImportedPicks` (recipient copy creation) | N copies, per recipient | ✅ `src/server/data/pick-recipients.ts:71` |
| `mergeCappersAction` (P4) | `capperId` only | N/A: the Pulse reads no capper field |
| Grading: P8 cron, P9 page-view, manual WIN / LOSS / PUSH | status | ❌ by design (above) |
| Edits to line / odds / units / team / market | - | There is no such path: a pick's fields are never edited after insert (P3 note). If one is added, it must call `revalidateLivePulse` |
| `deleteRecipientCopiesById` (admin cleanup, no runtime caller), `scripts/` backfills (`backfill-ml-side` rewrites `pickedSide`) | - | No Next context: the 15 min TTL |

`live-pulse-invalidation-acceptance-test.ts` enforces this: the grading files contain no Pulse bust, the cached
read is not on the dashboard tag, every function above busts, the manual-status bust is conditional, and every
source file that writes picks is classified.

## The capper roster (its own tag)

`getCapperRoster(userId)` (`server/data/capper-roster.ts`; `getCappersForUser` is the same thing) holds the
user's cappers - `id`, `name`, `colorTag`, `isFavorite`, favorites first then by name - in the Data Cache
under `cacheKeys.cappersRoster(userId)`, TTL 1 h as a backstop only. It has **its own tag, not the dashboard
one**: the dashboard tag is also busted by every pick write and grading pass, none of which touch the roster.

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
