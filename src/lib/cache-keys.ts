// Centralized cache identifiers. Every cached read and every mutation that
// invalidates it reference the same key from here, so the two sides can
// never drift apart into a silent staleness bug. Used both as
// unstable_cache keys/tags (dashboard) and as process-local memo keys
// (odds, liveScores - see ttl-memo.ts).
export const cacheKeys = {
  dashboard: (userId: string) => `dashboard:${userId}`,
  // The slow stats pages' entries (dashboard summary + capper panels, /cappers bundle, capper detail bundle). TAGGED
  // with this instead of dashboard(userId), and busted only by the user's own edits (a pick added, graded by hand or
  // deleted; a capper created, renamed, favorited, merged or deleted - revalidateUserStatsPages). Background changes
  // (grading, Telegram and Catalog imports, recipient copies) leave them alone: their 60 s TTL then serves the last
  // numbers at once and rebuilds in the background (unstable_cache's stale-while-revalidate), so a page never waits
  // on those statements after a background change. See docs/cache-invalidation-contract.md, "Stats pages".
  statsPages: (userId: string) => `stats-pages:${userId}`,
  // Per-user reads that are invalidated by exactly the mutations the dashboard
  // is (any change to the user's picks or cappers), so they carry their own key
  // and the dashboard(userId) TAG - see docs/cache-invalidation-contract.md.
  // `params` is every input that changes the result, already serialized.
  cappersPage: (userId: string, params: string) => `cappers-page:${userId}:${params}`,
  capperPage: (userId: string, capperId: string, params: string) => `capper-page:${userId}:${capperId}:${params}`,
  cappersWithPickCounts: (userId: string) => `cappers-with-pick-counts:${userId}`,
  // The /live category panel's ranking rows for one sport (queryCategoryPanel). Read only from the
  // user's picks (and the never-renamed sports table), so the dashboard(userId) TAG covers it.
  sportCategoryPanel: (userId: string, sportName: string) => `sport-category-panel:v1:${userId}:${sportName}`,
  // The user's capper roster (id, name, colorTag, isFavorite; favorites first). Its OWN tag, not
  // the dashboard one: the dashboard tag is also busted by every grading pass and pick write, none
  // of which touch the roster, and each bust would send the next page load back to the database.
  // Busted by exactly the capper writes: create (manual and import), rename, favorite, merge,
  // delete (revalidateCapperRoster, capper-roster.ts).
  cappersRoster: (userId: string) => `cappers-roster:${userId}`,
  // The user's learned team aliases (learned-team-aliases.ts). Own tag: busted only by an alias write or delete.
  learnedTeamAliases: (userId: string) => `learned-team-aliases:${userId}`,
  // The Live tab's Picks Pulse rows: the user's picks on one slate day (all sports), already reduced to the
  // live-portfolio rows; the day is in the key so a slate rollover is a fresh entry. TAGGED with livePulseTag below,
  // NOT the dashboard tag: grading does not bust it (the Pulse settles pending picks on live scores), only a change
  // to the day's pick set does (server/data/live-pulse-invalidation.ts).
  livePulseRows: (userId: string, dayKey: string) => `live-pulse-rows:v2:${userId}:${dayKey}`,
  livePulseTag: (userId: string, dayKey: string) => `live-pulse:${userId}:${dayKey}`,
  // My Parlays: the user's saved tickets and their legs (server/data/my-parlays.ts). TAGGED with myParlaysTag, busted
  // only by a save or a delete - a ticket's contents never change after that, and leg statuses are read separately
  // (picks by id, own-graded legs by id), so grading never busts it.
  myParlaysRows: (userId: string) => `my-parlays-rows:v2:${userId}`,
  myParlaysTag: (userId: string) => `my-parlays:${userId}`,
  // My Parlays' Eligible picks unused (server/data/my-parlays-eligible.ts), per user, gate and league set. TAGGED
  // with myParlaysTag (a save or delete changes which picks are on no parlay); a short TTL covers the rest.
  myParlaysEligible: (userId: string, gate: number, leagues: readonly string[]) => `my-parlays-eligible:v1:${userId}:${gate}:${[...leagues].sort().join(",")}`,
  // Every feature flag with the users it is switched on for - one entry shared
  // by all users (see feature-flags.ts). Nothing writes flags at request time
  // (they are flipped in SQL), so there is no revalidateTag for it: TTL only.
  // The admin-only Momentum stretch readout's hourly Unique net rows (server/data/momentum-stretches.ts). TTL only, no
  // tag: an average over weeks doesn't need to move on every grading pass.
  momentumStretches: (userId: string) => `momentum-stretches:v1:${userId}`,
  featureFlags: () => "feature-flags:all",
  // Every pro team row (teams table, ~139 rows) - one entry shared by all users, read by resolveTeam
  // (server/data/teams.ts). Busted only by the team-data cron's seed step when it wrote a row.
  teams: () => "teams:v1",
  // One college league's team rows (NCAAF ~265, NCAAB ~365), for the TeamLink index of that league only. TAGGED
  // with teams(), so the seed's one bust clears these too.
  collegeTeams: (sportKey: string) => `teams:v1:${sportKey}`,
  // One team's profile row (team_profile_snapshots), by league + slug or ESPN id. TAGGED with teamProfilesTag,
  // which the team-data cron's profiles step busts once after it rewrites the rows.
  teamProfile: (sportKey: string, slugOrEspnId: string) => `team-profile:v2:${sportKey}:${slugOrEspnId}`,
  teamProfilesTag: () => "team-profiles",
  // The Live tab's Heavy Consensus hit rate for one viewer (their own history,
  // never pooled across users). Every entry also carries the one shared tag
  // below, so the nightly recompute in refresh-scores clears all of them with a
  // single revalidateTag; the one-off backfill script has no Next context and
  // relies on the TTL.
  heavyConsensusRate: (userId: string) => `heavy-consensus-rate:${userId}`,
  heavyConsensusRateTag: () => "heavy-consensus-rate",
  // The platform rates table (platform-category-rates.ts), one entry shared by every user; its own tag, which the
  // nightly recompute in refresh-scores clears.
  platformRates: () => "platform-category-rates",
  // One /cappers panel at one window for one user (the dropdown fetch, api/cappers/panel).
  cappersPanel: (userId: string, panel: string, window: string) => `cappers-panel:${userId}:${panel}:${window}`,
  // Dated: the underlying OddsSnapshot row is itself (sportKey, fetchDate)-
  // scoped (its own Prisma unique constraint), so the cache key matches that
  // grain exactly - a day rollover naturally produces a fresh, never-yet-
  // cached key instead of relying on the TTL to notice the old day's entry
  // is stale. Every write path (odds.ts's seedOddsSnapshot/
  // backfillOddsForSport, nfl-prop-odds.ts's seedNflPropOddsForToday) must
  // pass the SAME fetchDate value it used for its own DB write, not a
  // separately-computed one - see each write path's own comment.
  odds: (sportKey: string, fetchDate: string) => `odds:${sportKey}:${fetchDate}`,
  // The ticker's slim view of the same (sportKey, fetchDate) snapshot - only
  // id/teams/commenceTime per game, never the bookmaker blob. Its OWN key (so
  // it can't collide with the full-blob entry above) but it is TAGGED with
  // odds(sportKey, fetchDate), which is what every OddsSnapshot write path
  // revalidates - see tickerOddsCacheParams (odds.ts).
  tickerOdds: (sportKey: string, fetchDate: string) => `ticker-odds:${sportKey}:${fetchDate}`,
  // /live's carried-over yesterday board (getYesterdayOddsForSport): the projected
  // games of the (sportKey, fetchDate) snapshot, fetchDate being the ET date BEFORE
  // today. Its own key (it must not collide with the full-blob or ticker entries) but
  // TAGGED with odds(sportKey, fetchDate) - see yesterdayOddsCacheParams (odds.ts).
  yesterdayOdds: (sportKey: string, fetchDate: string) => `yesterday-odds:${sportKey}:${fetchDate}`,
  // The FULL snapshot blob of a past ET day, read only to price a game that started on that day
  // (getPastDayOddsForSport, odds.ts). Its own key - never the today-keyed odds() entry - but TAGGED
  // with odds(sportKey, fetchDate), like yesterdayOdds.
  pastDayOdds: (sportKey: string, fetchDate: string) => `past-day-odds:${sportKey}:${fetchDate}`,
  // Today's projected board (getBoardOddsForSport, odds.ts) - same projection as
  // yesterdayOdds, its own key, TAGGED with odds(sportKey, fetchDate).
  boardOdds: (sportKey: string, fetchDate: string) => `board-odds:${sportKey}:${fetchDate}`,
  // ONE game of the (sportKey, fetchDate) snapshot, in full (every book, every market, props included) - what an
  // import prices a matched game against (odds.ts createRequestOddsLoader / readOddsEvents). Keyed by the odds event
  // id, TAGGED with odds(sportKey, fetchDate) so every snapshot write path's revalidateTag drops it.
  oddsEvent: (sportKey: string, fetchDate: string, eventId: string) => `odds-event:${sportKey}:${fetchDate}:${eventId}`,
  // The "who fetches from the Odds API when today's row is missing" claim (see
  // odds-seed-claim.ts) - with a time bucket appended, the claim entry itself.
  oddsSeedClaim: (sportKey: string, fetchDate: string) => `odds-seed-claim:${sportKey}:${fetchDate}`,
  // The newest stored fresh bulk listing for a sport (fresh-odds.ts): read once per 10 minutes fleet-wide instead of
  // once per import request. Its own key, revalidated by the one writer (the purchase) so a new listing is seen at once.
  oddsFresh: (sportKey: string) => `odds-fresh:${sportKey}`,
  liveScores: (sportKey: string) => `live-scores:${sportKey}`,
  // Page-load persistFinalScores throttle (see page-grading.ts): the memo key
  // per sport, and - with a time bucket appended - the window-claim entry.
  pageGradingPersist: (sportKey: string) => `page-grading-persist:${sportKey}`,
  // Per-GAME live state (win probability, current base/out, current pitcher -
  // see live-game-state.ts), distinct from liveScores above which is one
  // batch call per sport. Keyed by sport + the sport's own game id (MLB:
  // gamePk) so concurrent games never collide in the cache or the ttl-memo.
  liveGameState: (sportKey: string, gameId: string) => `live-game-state:${sportKey}:${gameId}`,
  // One league's roster rows (nfl/nhl/nba/mlb-roster-cache.ts readAll), behind
  // the import name matching, the prop-grading views and the NFL bulk-import name
  // list (getCachedNflRosterFullNames). Only the roster loader writes the tables:
  // the daily refresh-rosters cron revalidates a league's tag after every committed
  // load of that league, 0 rows written included (rosterCacheTagsToRevalidate),
  // which also picks up a manual scripts/load-*-roster.ts --commit; until then, the TTL.
  rosterRows: (league: string) => `roster-rows:${league.toLowerCase()}`,
  // Process-local memo key for a sport's id by name (sport-ids.ts). No tag:
  // sports rows are never renamed or deleted, and a miss is never cached.
  sportIdByName: (name: string) => `sport-id:${name}`,
  // Same, for the case-insensitive lookup (getSportIdByNameInsensitive): keyed on the folded name so
  // "MLB" and "mlb" share one entry.
  sportIdByNameInsensitive: (name: string) => `sport-id-ci:${name.toLowerCase()}`,
  // The /admin ops console's red-dot summary (server/data/admin-status.ts): one
  // entry shared by the admins, no user data in it. TTL only - the tab pages
  // read fresh, so a dot can trail its page by up to the TTL.
  adminStatus: () => "admin-status",
  // Feed health's ⚠ Check feed count (server/data/feed-health.ts): the Feed
  // health tab dot and the header's Admin badge. Same TTL and sharing as
  // adminStatus; the tab page itself reads fresh.
  feedHealth: () => "feed-health",
  // The 7-day schedule store (server/data/schedule-store.ts getStoredSchedule):
  // one league's stored days from today, keyed by Eastern day, TAGGED with
  // scheduleTag(sportKey) so the daily pull's revalidateTag drops every day's
  // entry for that league.
  schedule: (sportKey: string, day: string) => `schedule:${sportKey}:${day}`,
  scheduleTag: (sportKey: string) => `schedule:${sportKey}`,
  // Consensus Hybrid's recent swings (server/data/recent-swings.ts): every team in
  // a sport, its last n finished games against their stored lines, as of one
  // Eastern day - shared by every user that day. TTL only: the games it reads
  // started before the day began, and no write path needs to bust it.
  recentSwings: (sportKey: string, day: string, n: number) => `recent-swings:${sportKey}:${day}:${n}`,
  // How many PENDING Telegram-ingest review items a user has (the sidebar badge): one entry per user, revalidated by
  // exactly the writes that change the PENDING set (ingest creates items, resolve, dismiss). TTL is a backstop.
  ingestReviewCount: (userId: string) => `ingest-review-count:${userId}`,
  // Per-user page reads built from the user's pick rows (server/data/user-pick-caches.ts): the /live board window,
  // the /picks list, summary, at-a-glance cards, Day consensus pills and capper all-time records. Every entry carries
  // BOTH picksTag(userId) and dashboard(userId): every pick write, capper write (names and isTest are joined on) and
  // grading pass already busts dashboard(userId) (revalidateUserPickCaches busts both), and the ev-check cron busts
  // picksTag(userId) ALONE when a pick's visible +EV badge changes (the badge columns are in the board and /picks
  // rows, not in any dashboard entry). See docs/cache-invalidation-contract.md, "Per-user pick reads".
  // Every key holds the userId: no entry is ever shared between users.
  picksTag: (userId: string) => `picks:${userId}`,
  // The board window is read for [fromMs, toMs] already widened to BOARD_WINDOW_BUCKET_MS boundaries, so the key is
  // the same for every request on the same board (the bounds come from the cards' start times, never from now).
  boardWindow: (userId: string, sportId: string, fromMs: number, toMs: number) => `board-window:v1:${userId}:${sportId}:${fromMs}:${toMs}`,
  // `params` is every filter the read takes, serialized by the caller (Eastern day keys, never a timestamp).
  picksList: (userId: string, params: string) => `picks-list:v1:${userId}:${params}`,
  picksSummary: (userId: string, params: string) => `picks-summary:v1:${userId}:${params}`,
  picksGlance: (userId: string, startDateKey: string, endDateKey: string) => `picks-glance:v1:${userId}:${startDateKey}:${endDateKey}`,
  picksConsensus: (userId: string, startDateKey: string, endDateKey: string) => `picks-consensus:v1:${userId}:${startDateKey}:${endDateKey}`,
  // `capperSet` is a digest of the sorted capper ids (the list can be hundreds of ids long).
  capperAllTimeRecords: (userId: string, capperSet: string) => `capper-records:v1:${userId}:${capperSet}`,
} as const;
