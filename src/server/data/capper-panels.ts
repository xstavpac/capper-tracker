// The /dashboard panels ("right now": streaks and recent form), all from ONE statement:
//   Hot Hand | League Savant | Best last 20
//   Coldest  | Falling off   | Worst last 20
// Hot Hand and Coldest are the panels that used to sit on /cappers, built from the same SQL fragments
// (cappers-page-aggregates.ts: panelSql, formLookupCte, fallingCte) on the same roster (test cappers
// left out). League Savant is league-savant.ts's CTEs. Best / Worst last 20 read each active
// capper's newest 20 graded picks; this file applies their thresholds. No pick row ever reaches JS.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { round2, SCORECARD_WIN_THRESHOLD, DASHBOARD_REPORTS_CACHE_TTL_SECONDS, STATS_PAGES_MAX_STALE_SECONDS } from "@/server/data/stats";
import { ORDER_GRADED_DESC } from "@/server/data/capper-list-aggregates";
import { fallingCte, fallingEntriesFromRows, formLookupCte, panelRange, panelSql, streakEntriesFromRows } from "@/server/data/cappers-page-aggregates";
import { SAVANT_OUTPUTS, savantCtes, savantFromRows, type SavantFeed } from "@/server/data/league-savant";
import { LIVE_SPORTS } from "@/server/data/odds";
import { scoreboardPostedSinceCappersSelect } from "@/server/data/scoreboard-fragments";
import { DEFAULT_PANEL_WINDOW, LAST20_PANEL_COUNT, type FallingEntry, type StreakEntry } from "@/lib/cappers-panels";
import type { LeagueSavant } from "@/lib/league-savant";
import { cachedByTag } from "@/server/data/cached";
import { cacheKeys } from "@/lib/cache-keys";
import { getViewerScope, ownScope, pickScopeSql, rosterCteSql, scopeKeyPart, scopeTags, type ViewerScope } from "@/server/data/viewer-scope";

// Best / Worst last 20 only: cappers with no picks logged (datePosted) in this window drop off, and
// reappear the moment they log a new one. (Hot Hand / Coldest have their own "This week" eligibility;
// Falling off has none.)
export const ACTIVITY_WINDOW_DAYS = 14;

// Best/Worst Last-20's window - "last 20 graded picks" is the panel's own name.
export const RECENT_FORM_WINDOW = 20;
// Need at least half the window decided before recent form means anything.
export const RECENT_FORM_MIN_SAMPLE = 10;
// Same shrinkage strength as weightedRoiScore, applied to win% instead of
// ROI for Best Last-20 - kept identical for consistency across the app's
// two weighted-ranking mechanisms. Ranks the panel only - the displayed
// record/win% is always the raw recent rate, never the shrunk score.
export const RECENT_FORM_SHRINKAGE_K = 10;
// The line between Best and Worst Last-20: the app-wide win% color rule (getRecordColor).
export const BEST_LAST20_MIN_WIN_PCT = 50;

// Deliberately simple - just the raw record and win% over the last 20 graded
// picks (pushes count in the denominator).
export type BestLast20Entry = {
  capperId: string;
  name: string;
  colorTag: string | null;
  wins: number;
  losses: number;
  pushes: number;
  recentWinPct: number;
  weightedScore: number; // ranks the panel only, never displayed
};

export type CapperPanels = {
  // The /cappers Hot Hand / Coldest rows at "This week" (the window dropdown fetches the others
  // through /api/cappers/panel, as it always has).
  hottest: StreakEntry[];
  coldest: StreakEntry[];
  // Each in-season league's best cappers this season (league-savant.ts).
  savant: LeagueSavant;
  // `pct` (the decline as a percentage of the capper's norm) is negative, steepest first.
  falling: FallingEntry[];
  // Best: recent win% at or above BEST_LAST20_MIN_WIN_PCT, best first; Worst: below it, worst
  // first. One pool split in two, so no capper is ever in both. At most LAST20_PANEL_COUNT each
  // (the card shows LAST20_COLLAPSED_COUNT until "See more").
  bestLast20: BestLast20Entry[];
  worstLast20: BestLast20Entry[];
};

// The cache slot is chosen by this string alone (cachedByTag's callback text is
// identical for every user), so every input that changes the result must
// appear here. Distinct from cacheKeys.dashboard - that one is only the shared
// invalidation tag. "v5": the shape changed, and an entry cached by a previous
// deploy must not be read as the new one.
export function capperPanelsCacheKey(userId: string): string {
  return `capper-panels:v5:${userId}`;
}

// Reads only Pick rows (plus the roster), so it shares getDashboardSummary's tag and TTL: statsPages(userId), cleared
// by the user's own edits; background changes are picked up by the TTL's background rebuild (cacheKeys.statsPages,
// docs/cache-invalidation-contract.md).
// A private client under live reads (viewer-scope.ts) gets its own key and the source's tag as well.
export async function getCapperPanels(userId: string): Promise<CapperPanels> {
  const viewer = await getViewerScope(userId);
  return cachedByTag(
    capperPanelsCacheKey(userId) + scopeKeyPart(viewer),
    DASHBOARD_REPORTS_CACHE_TTL_SECONDS,
    () => computeCapperPanels(userId, new Date(), LIVE_SPORTS, viewer),
    viewer.shared ? scopeTags(viewer, cacheKeys.statsPages) : [cacheKeys.statsPages(userId)],
    { maxStaleSeconds: STATS_PAGES_MAX_STALE_SECONDS }
  );
}

// The one statement. Exported so tests and measurements run exactly what production runs.
// `feeds`: the leagues the game feed knows, by feed key; a parameter only so tests can name their own.
export function buildCapperPanelsQuery(userId: string, now: Date, feeds: readonly SavantFeed[] = LIVE_SPORTS, viewer?: ViewerScope): Prisma.Sql {
  const v = viewer ?? ownScope(userId);
  const weekRange = panelRange(DEFAULT_PANEL_WINDOW, now);
  const activityCutoff = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * 86400000);
  const ctes: [string, Prisma.Sql][] = [
    ["roster", rosterCteSql(v)],
    ["hot", panelSql("hottest", v, weekRange)],
    ["cold", panelSql("coldest", v, weekRange)],
    formLookupCte(v),
    fallingCte(),
    // The cappers with a pick posted in the last ACTIVITY_WINDOW_DAYS (daily scoreboard plus that first day from picks).
    ["l20_active", scoreboardPostedSinceCappersSelect({ userId, viewer: v, since: activityCutoff })],
    // Each active roster capper's newest RECENT_FORM_WINDOW graded picks (WIN / LOSS / PUSH), most
    // recently graded first, as W / L / P counts. One small row per capper with enough of them.
    [
      "l20",
      Prisma.sql`
        SELECT r.id AS "capperId", r.name, r."colorTag", f.wins, f.losses, f.pushes
        FROM roster r
        CROSS JOIN LATERAL (
          SELECT (count(*) FILTER (WHERE q.st = 'WIN'))::int AS wins,
                 (count(*) FILTER (WHERE q.st = 'LOSS'))::int AS losses,
                 (count(*) FILTER (WHERE q.st = 'PUSH'))::int AS pushes
          FROM (
            SELECT p.status::text AS st
            FROM picks p
            WHERE ${pickScopeSql(v)} AND p."capperId" = r.id AND p.status IN ('WIN', 'LOSS', 'PUSH')
            ORDER BY ${ORDER_GRADED_DESC}
            LIMIT ${RECENT_FORM_WINDOW}
          ) q
        ) f
        WHERE f.wins + f.losses + f.pushes >= ${RECENT_FORM_MIN_SAMPLE}
          AND r.id IN (SELECT "capperId" FROM l20_active)
      `,
    ],
    ...savantCtes(v, now, feeds),
  ];
  const outputs = ["hot", "cold", "falling", "l20", ...SAVANT_OUTPUTS];
  return Prisma.sql`
    WITH ${Prisma.join(
      ctes.map(([name, sql]) => Prisma.sql`${Prisma.raw(name)} AS (${sql})`),
      ",\n"
    )}
    SELECT jsonb_build_object(${Prisma.join(
      outputs.map((n) => Prisma.sql`${n}::text, COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM ${Prisma.raw(n)} o), '[]'::jsonb)`),
      ", "
    )}) AS out
  `;
}

// `now` and `feeds` are parameters only so tests can pin them; production passes neither.
export async function computeCapperPanels(userId: string, now: Date = new Date(), feeds: readonly SavantFeed[] = LIVE_SPORTS, viewer?: ViewerScope): Promise<CapperPanels> {
  const rows = await prisma.$queryRaw<{ out: Record<string, any[]> }[]>(buildCapperPanelsQuery(userId, now, feeds, viewer));
  const out = rows[0]?.out ?? {};

  const pool: BestLast20Entry[] = (out.l20 ?? []).map((r) => {
    const wins = Number(r.wins);
    const losses = Number(r.losses);
    const pushes = Number(r.pushes);
    const decided = wins + losses + pushes;
    const recentWinPct = round2((wins / decided) * 100);
    // Same shrinkage idea as weightedRoiScore, but pulling toward the
    // -110 breakeven win% (52.4) instead of a 0% ROI prior - ranks the two
    // panels only; the displayed record/win% is always the raw recent
    // rate, same "sort weighted, show raw" pattern as the main leaderboard.
    const weightedScore = round2((decided * recentWinPct + RECENT_FORM_SHRINKAGE_K * SCORECARD_WIN_THRESHOLD) / (decided + RECENT_FORM_SHRINKAGE_K));
    return { capperId: r.capperId, name: r.name, colorTag: r.colorTag, wins, losses, pushes, recentWinPct, weightedScore };
  });
  // A total order (score, then name, then id), so equal scores never depend on the rows' arrival order.
  const byName = (a: BestLast20Entry, b: BestLast20Entry) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.capperId < b.capperId ? -1 : 1);
  const isBest = (e: BestLast20Entry) => e.recentWinPct >= BEST_LAST20_MIN_WIN_PCT;

  return {
    hottest: streakEntriesFromRows(out.hot, false),
    coldest: streakEntriesFromRows(out.cold, true),
    savant: savantFromRows(out.sv_leagues, out.savant),
    falling: fallingEntriesFromRows(out.falling),
    bestLast20: pool.filter(isBest).sort((a, b) => b.weightedScore - a.weightedScore || byName(a, b)).slice(0, LAST20_PANEL_COUNT),
    worstLast20: pool.filter((e) => !isBest(e)).sort((a, b) => a.weightedScore - b.weightedScore || byName(a, b)).slice(0, LAST20_PANEL_COUNT),
  };
}
