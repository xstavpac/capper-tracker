import { matchupText } from "@/lib/matchup-label";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { picksRedirectTarget } from "@/lib/picks-redirects";
import { getFilteredPicksForUser, getSportsWithLeagues, withCapperAndSportNames } from "@/server/data/picks";
import {
  getPicksSummary,
  summarizeLoadedPicks,
  getCapperAllTimeRecords,
  getFinalScoresForPicks,
  getFeedStatusesForPicks,
} from "@/server/data/picks-summary";
import { getCappersForUser } from "@/server/data/cappers";
import { GradeDuePicks } from "@/components/picks/grade-due-picks";
import { LIVE_SPORTS, RESOLVABLE_SPORT_KEYS } from "@/server/data/odds";
import { gradeablePicks } from "@/lib/gradeable-picks";
import { getParlaysForUser } from "@/server/data/parlays";
import { LegStatusButtons } from "@/components/dashboard/leg-status-buttons";
import { RowDeleteButton } from "@/components/dashboard/row-delete-button";
import { deleteParlayAction } from "@/server/actions/parlays";
import { formatEastern, easternDefaultDayKey, easternDayStart, easternDateRange } from "@/lib/dates";
import { chipSetForLeague, type PickCategoryKey } from "@/server/data/stats";
import { PicksFilterBar } from "@/components/picks/picks-filter-bar";
import { PickLedger, type LedgerSectionSummary } from "@/components/picks/pick-ledger";
import { PicksSummaryStrip } from "@/components/picks/picks-summary-strip";
import { DateNavigator } from "@/components/picks/date-navigator";
import { AtAGlance, GlanceCapperCard, MostBackedCard, type MostBackedItem } from "@/components/picks/at-a-glance";
import { getDayConsensus, getDayWinnersAndLosers, getLiveGameHrefs, getMostBacked } from "@/server/data/picks-glance";
import { MomentumCard } from "@/components/picks/momentum-card";
import { momentumEvents, uniqueMomentumEvents } from "@/lib/momentum";
import { summarizeUniquePicks } from "@/lib/unique-picks";
import { cumulativeUnitsSeries, resolveDateFilter, sportChipLayout, type HeaderPick } from "@/lib/picks-header";
import {
  betTypeFilterCategory,
  firstHalfLabelPrefixForChipSet,
  visibleBetTypeOptionsForChipSet,
  type BetTypeFilterKey,
} from "@/lib/bet-type-filter";
import { formatLegOdds, marketTag, splitIntoSections, dayConsensusHints, sideLabel, winUnits } from "@/lib/pick-display";
import { loadMlpLegs, toLedgerPick, toLedgerRow } from "@/server/data/picks-ledger-rows";
import { olderPicksQueryKey, type OlderPicksQuery } from "@/lib/older-picks";
import { formatPickLabel } from "@/lib/bet-line";
import type { PickStatus } from "@prisma/client";
import { PageBanner } from "@/components/dashboard/page-banner";
import { ThemedPage } from "@/components/dashboard/themed-page";
import { TINTS } from "@/components/dashboard/panel-shell";
import { LivePortfolioProvider } from "@/components/picks/live-portfolio";
import { toLivePortfolioRows } from "@/server/data/live-portfolio-rows";
import { getNavFeatureFlags, ADMIN_OPS_CONSOLE_FLAG_KEY } from "@/server/data/feature-flags";
import { getUniqueHourlyNetCached } from "@/server/data/momentum-stretches";
import { summarizeStretches } from "@/lib/momentum-stretches";

// betTypeOptionsForChipSet/firstHalfLabelPrefixForChipSet/
// visibleBetTypeOptionsForChipSet now live in lib/bet-type-filter.ts (moved
// there so the sport-gating decision - not just the pick classification - is
// covered by a real, executable test; that file can't call chipSetForLeague
// itself and stay client-safe, so it takes an already-resolved chip set
// instead of a sportName). The two thin wrappers below just do that
// resolution. `undefined` (no sportId filter selected) resolves to `null` -
// every option is relevant then, and the first-half label is "1H / F5".
function chipSetForSport(sportName: string | undefined): PickCategoryKey[] | null {
  return sportName ? chipSetForLeague(sportName) : null;
}

function firstHalfLabelPrefix(sportName: string | undefined): "F5" | "1H" | "1H / F5" {
  return firstHalfLabelPrefixForChipSet(chipSetForSport(sportName));
}

// Short badge text for a leg's period (parlay legs below still use this), or
// null for a plain full-game pick. FIRST_HALF keeps the sport-aware F5/1H
// split; the rest are the standard quarter / hockey-period / 2nd-half
// shorthands.
const PERIOD_BADGE: Record<string, string> = {
  SECOND_HALF: "2H",
  FIRST_QUARTER: "Q1",
  SECOND_QUARTER: "Q2",
  THIRD_QUARTER: "Q3",
  FOURTH_QUARTER: "Q4",
  FIRST_PERIOD: "P1",
  SECOND_PERIOD: "P2",
  THIRD_PERIOD: "P3",
  REGULATION: "3-Way",
};
function periodBadgeLabel(period: string, sportName: string | undefined): string | null {
  if (period === "FIRST_HALF") return firstHalfLabelPrefix(sportName);
  return PERIOD_BADGE[period] ?? null;
}

// Thin resolution wrapper - the filter bar's live client-side update needs
// this computed for EVERY sport up front (see optionsBySportId below), not
// just whichever one happens to be selected server-side at render time.
function computeVisibleBetTypeOptions(sportName: string | undefined): { value: BetTypeFilterKey; label: string }[] {
  return visibleBetTypeOptionsForChipSet(chipSetForSport(sportName));
}

export default async function PicksPage({
  searchParams,
}: {
  searchParams: {
    capperId?: string;
    sportId?: string;
    status?: string;
    momentum?: string;
    betType?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
  };
}) {
  // /picks?momentum=live (the old Live view of the Momentum card) is the Live tab's Picks Pulse now: no reads here.
  const moved = picksRedirectTarget(searchParams);
  if (moved) redirect(moved);
  const user = await requireUser();

  const now = new Date();
  // The default day stays on the previous Eastern day until 4:00 AM Eastern; an explicit date param is never shifted.
  const todayKey = easternDefaultDayKey(now);
  const betTypeFilter = (searchParams.betType as BetTypeFilterKey) || undefined;
  // A range longer than MAX_PICKS_RANGE_DAYS comes back clamped; everything below uses these keys.
  const { startDateKey, endDateKey, isRange, clamped } = resolveDateFilter(searchParams, todayKey);

  const sportIdFilter = searchParams.sportId || undefined;
  const filters = {
    capperId: searchParams.capperId || undefined,
    sportId: sportIdFilter,
    status: (searchParams.status as PickStatus) || undefined,
    startDateKey,
    endDateKey,
  };

  // Most Backed is about games still to come: today or later only. A past day has no such card.
  const showBacked = endDateKey >= todayKey;

  // The Momentum card's stretch readout is admin-only and about right now, so it shows on today's view
  // only. The flag answer is the layout's cached snapshot (same request), not a new read.
  const [isAdmin] = await getNavFeatureFlags([ADMIN_OPS_CONSOLE_FLAG_KEY], user.id);
  const showStretches = isAdmin && !isRange && startDateKey === todayKey;

  const [loadedPicks, cappers, sports, parlays, sqlSummary, glance, backed, dayConsensus, stretchRows] = await Promise.all([
    // The sport chip is applied in JS below (not in this query) so the sport
    // chips' counts can reflect every sport under the other active filters.
    getFilteredPicksForUser(user.id, { ...filters, sportId: undefined }),
    getCappersForUser(user.id),
    getSportsWithLeagues(),
    getParlaysForUser(user.id, {
      capperId: filters.capperId,
      startDateKey: filters.startDateKey,
      endDateKey: filters.endDateKey,
    }),
    // Bet type is derived in JS, so with that chip on the summary is computed
    // from the already-loaded rows instead (see summarizeLoadedPicks).
    betTypeFilter ? Promise.resolve(null) : getPicksSummary(user.id, filters),
    // The "at a glance" row follows the day (or range) alone, never the capper / sport / result chips.
    getDayWinnersAndLosers(user.id, startDateKey, endDateKey),
    showBacked ? getMostBacked(user.id, startDateKey, endDateKey, now) : Promise.resolve(null),
    // The pills count the whole day, never just the rows the filters leave on screen.
    getDayConsensus(user.id, startDateKey, endDateKey),
    // One grouped hourly query, cached 15 min (momentum-stretches.ts); nothing for anyone else.
    showStretches ? getUniqueHourlyNetCached(user.id, now) : Promise.resolve(null),
  ]);
  const stretches = stretchRows ? summarizeStretches(stretchRows) : null;
  // Capper and sport names come from the roster and sports list loaded above, not a per-pick include.
  const allPicks = await withCapperAndSportNames(loadedPicks, cappers, sports);

  // Bet type is derived (betDetail text for NRFI/YRFI), not a stored column,
  // so it's filtered here rather than in the DB query.
  const sportScopedPicks = allPicks.filter((p) => !betTypeFilter || betTypeFilterCategory(p) === betTypeFilter);
  const picks = sportIdFilter ? sportScopedPicks.filter((p) => p.sportId === sportIdFilter) : sportScopedPicks;
  const summary = sqlSummary ?? summarizeLoadedPicks(picks);

  const loadedCapperIds = Array.from(new Set(picks.map((p) => p.capperId)));
  // An MLP (lib/mlp.ts) is on no game: no final score, no live status - only its legs (one read, loadMlpLegs).
  const [capperRecords, finalScores, mlpLegs] = await Promise.all([
    getCapperAllTimeRecords(user.id, loadedCapperIds),
    getFinalScoresForPicks(
      picks.filter((p) => p.betType !== "MLP").map((p) => ({
        id: p.id,
        sportName: p.sport.name,
        status: p.status,
        gameTime: p.gameTime,
        homeTeam: p.homeTeam,
        awayTeam: p.awayTeam,
        betDetail: p.betDetail,
        gameNumber: p.gameNumber,
      })),
      now
    ),
    loadMlpLegs(picks),
  ]);

  // Live status only for started, ungraded picks with no final result yet.
  const feedStatuses = await getFeedStatusesForPicks(
    picks
      .filter((p) => p.status === "PENDING" && p.betType !== "MLP" && !finalScores.has(p.id))
      .map((p) => ({ id: p.id, sportName: p.sport.name, homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: p.gameTime, gameNumber: p.gameNumber })),
    now
  );

  // Grading is not part of this render. If a pending pick on screen belongs to a
  // game that is already over, GradeDuePicks (below) grades after paint and
  // refreshes only when a status actually changed - see lib/gradeable-picks.ts.
  const gradeable = gradeablePicks(
    picks.map((p) => {
      const sportKey = LIVE_SPORTS.find((s) => s.label === p.sport.name)?.key ?? null;
      return {
        id: p.id,
        sportKey: sportKey && RESOLVABLE_SPORT_KEYS.includes(sportKey) ? sportKey : null,
        status: p.status,
        hasFinalResult: finalScores.has(p.id),
        feedStatus: feedStatuses.get(p.id)?.status ?? null,
      };
    })
  );

  // Precomputed for every sport (plus "" for "All sports") so the filter bar
  // can update the bet-type options live, client-side, as soon as the sport
  // selection changes - no full page reload required.
  const optionsBySportId: Record<string, { value: BetTypeFilterKey; label: string }[]> = {
    "": computeVisibleBetTypeOptions(undefined),
  };
  for (const s of sports) {
    optionsBySportId[s.id] = computeVisibleBetTypeOptions(s.name);
  }

  const sportChips = sportChipLayout(
    sportScopedPicks.map((p) => ({ sportId: p.sportId, sportName: p.sport.name })),
    sportIdFilter ?? null
  );
  const headerPicks: HeaderPick[] = picks.map((p) => ({
    capperId: p.capperId,
    capperName: p.capper.name,
    sportId: p.sportId,
    sportName: p.sport.name,
    status: p.status,
    units: p.units,
    odds: p.odds,
    gameTime: p.gameTime,
    gradedAt: p.gradedAt,
  }));
  const momentum = isRange ? { events: [], unstamped: 0 } : momentumEvents(headerPicks);
  const uniqueMomentum = isRange ? { events: [], unstamped: 0 } : uniqueMomentumEvents(picks);
  const otherFiltersActive =
    Boolean(filters.capperId) || Boolean(filters.sportId) || Boolean(filters.status) || Boolean(betTypeFilter);
  const dateFilterActive = Boolean(searchParams.date) || isRange;
  const hasActiveFilters = otherFiltersActive || dateFilterActive;

  const dayFmt = (key: string, opts: Intl.DateTimeFormatOptions) => formatEastern(easternDayStart(key), opts);

  const subtitleDate = isRange
    ? dayFmt(startDateKey, { month: "short", day: "numeric" }) +
      " - " +
      dayFmt(endDateKey, { month: "short", day: "numeric", year: "numeric" })
    : dayFmt(startDateKey, { weekday: "long", month: "short", day: "numeric" });

  const dateChipLabel = isRange
    ? dayFmt(startDateKey, { month: "short", day: "numeric" }) + " - " + dayFmt(endDateKey, { month: "short", day: "numeric" })
    : startDateKey === todayKey
      ? "Today"
      : dayFmt(startDateKey, { month: "short", day: "numeric" });
  // "Default" means the chip reads Today with nothing to clear.
  const dateIsDefault = !isRange && startDateKey === todayKey;

  const ledgerPicks = picks.map((p) => toLedgerPick(p, { now, finalScores, feedStatuses }));
  const hints = dayConsensusHints(ledgerPicks, dayConsensus);
  // Each consensus pill and each Most Backed row opens its game's Live page, where the slate has it.
  const gameKey = (g: { sportName: string; homeTeam: string; awayTeam: string; gameTime: Date }) => [g.sportName, g.homeTeam, g.awayTeam, g.gameTime.getTime()].join("|");
  const linkable = new Map(
    [...ledgerPicks.filter((p) => hints.has(p.id)), ...(backed?.rows ?? [])].map((g) => [gameKey(g), { key: gameKey(g), sportName: g.sportName, homeTeam: g.homeTeam, awayTeam: g.awayTeam, gameTime: g.gameTime }])
  );
  const gameHrefs = await getLiveGameHrefs(Array.from(linkable.values()));
  const backedItems: MostBackedItem[] = (backed?.rows ?? []).map((r) => ({
    key: [gameKey(r), r.betType, r.period, r.side].join("|"),
    label: sideLabel(r),
    tag: marketTag({ betType: r.betType, period: r.period, sportName: r.sportName, betDetail: r.side }),
    matchup: matchupText(r.sportName, r.awayTeam, r.homeTeam),
    gameTimeIso: r.gameTime.toISOString(),
    cappers: r.cappers,
    href: gameHrefs.get(gameKey(r)) ?? null,
  }));
  // What "Load older picks" follows: the page's own filters, and the first day of the window it
  // shows (older rows are strictly before it - the resolved key, so a click after midnight can't
  // move the window under the rows already on screen).
  const olderQuery: OlderPicksQuery = {
    capperId: filters.capperId,
    sportId: sportIdFilter,
    status: filters.status,
    betType: betTypeFilter,
    before: startDateKey,
  };
  const livePicks = ledgerPicks.filter((p) => p.phase === "live").length;
  // The live portfolio: today's slate only (the same Eastern day the sections use), from rows already
  // loaded - the ledger's Winning / Losing chips, one score poll (components/picks/live-portfolio.tsx).
  // No live line here (that is the Live tab's Picks Pulse), so no snapshot rows are read.
  const liveToday = !isRange && startDateKey === todayKey;
  const liveRows = liveToday ? toLivePortfolioRows(picks) : [];
  const laterPicks = ledgerPicks.filter((p) => p.phase === "pending").length;

  // The Settled header's own record and net units (same units math as each row's Won / Lost pill).
  const sectionSummary = (rows: typeof ledgerPicks): LedgerSectionSummary => {
    const t = { wins: 0, losses: 0, pushes: 0, netUnits: 0 };
    for (const { source: p } of rows) {
      if (p.status === "WIN") {
        t.wins++;
        t.netUnits += winUnits(p.units, p.odds);
      } else if (p.status === "LOSS") {
        t.losses++;
        t.netUnits -= p.units;
      } else if (p.status === "PUSH") t.pushes++;
    }
    return { ...t, netUnits: Math.round(t.netUnits * 100) / 100 };
  };

  const sections = splitIntoSections(ledgerPicks).map((section) => ({
    key: section.key,
    summary: section.key === "settled" ? sectionSummary(section.picks) : undefined,
    rows: section.picks.map((lp) =>
      toLedgerRow(lp, {
        capperRecords,
        finalScores,
        feedStatuses,
        consensus: hints.get(lp.id) ?? null,
        consensusHref: hints.has(lp.id) ? (gameHrefs.get(gameKey(lp)) ?? null) : null,
        mlpLegs,
        viewerId: user.id,
      })
    ),
  }));

  return (
    <>
    <PageBanner variant="picks" title="Picks" motto="EVERY PICK · EVERY RESULT" />
    <ThemedPage>
      <div>
        {gradeable.sportKeys.length > 0 && <GradeDuePicks sportKeys={gradeable.sportKeys} dueKey={gradeable.dueKey} />}
        <div className="space-y-3.5">
          <DateNavigator
            dateKey={startDateKey}
            label={subtitleDate}
            isRange={isRange}
            isToday={dateIsDefault}
            countText={picks.length + " pick" + (picks.length === 1 ? "" : "s")}
          />

          <LivePortfolioProvider rows={liveRows} dayKey={todayKey} serverNowMs={now.getTime()} available={liveToday}>

          <PicksSummaryStrip
            summary={summary}
            unique={summarizeUniquePicks(picks)}
            series={cumulativeUnitsSeries(headerPicks)}
            live={livePicks}
            later={laterPicks}
          />

          {/* One day only: a range has no single "today" to chart. Same rows and filters as the Net Units tile. */}
          {!isRange && (
            <MomentumCard events={momentum.events} unstamped={momentum.unstamped} uniqueEvents={uniqueMomentum.events} uniqueUnstamped={uniqueMomentum.unstamped} tileNet={summary.netUnits} isToday={startDateKey === todayKey} dayEnd={easternDateRange(startDateKey, startDateKey).end.getTime()} todayKey={betTypeFilter ? undefined : todayKey} rangeFilters={betTypeFilter ? undefined : { capperId: filters.capperId, sportId: sportIdFilter, status: filters.status }} stretches={stretches} />
          )}

          <AtAGlance label={dateChipLabel + " at a glance"} columns={backed ? 3 : 2}>
            <GlanceCapperCard kind="winners" rows={glance.winners} today={dateIsDefault} />
            <GlanceCapperCard kind="losers" rows={glance.losers} today={dateIsDefault} />
            {backed && (
              // Two across (640-1099px) the third card takes the full row under the other two.
              <div className="sm:max-[1099px]:col-span-2">
                <MostBackedCard rows={backedItems} upcoming={backed.upcoming} />
              </div>
            )}
          </AtAGlance>

          <PicksFilterBar
            cappers={cappers.map((c) => ({ value: c.id, label: c.name }))}
            sportChips={sportChips}
            betTypeOptionsBySportId={optionsBySportId}
            todayKey={todayKey}
            dateLabel={dateChipLabel}
            dateIsDefault={dateIsDefault}
            dateStart={startDateKey}
            dateEnd={endDateKey}
            isRange={isRange}
            rangeClamped={clamped}
          />

          {picks.length === 0 && (
            <div className={"rounded-[18px] border p-10 text-center " + TINTS.neutral.card}>
              <p className="text-[13px] font-medium text-muted-foreground">
                {hasActiveFilters ? "No picks match these filters." : "No picks for this day yet."}
              </p>
            </div>
          )}
          {/* Keyed by the day, so a new day starts from its own defaults (Settled open or closed, 25 rows,
              no older picks loaded). */}
          <PickLedger
            key={startDateKey + ":" + endDateKey}
            sections={sections}
            showDate={isRange}
            collapseSettled={dateIsDefault && sections.some((s) => s.key !== "settled")}
            olderQuery={olderQuery}
            olderQueryKey={olderPicksQueryKey(olderQuery)}
          />
          </LivePortfolioProvider>
        </div>

        {parlays.length > 0 && (
          <div className="mt-8">
            <h2 className="mb-3 text-lg font-semibold">Parlays</h2>
            <div className="space-y-3">
              {parlays.map((parlay) => {
                const statusColor =
                  parlay.status === "WIN"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : parlay.status === "LOSS"
                      ? "text-red-600 dark:text-red-400"
                      : parlay.status === "PENDING"
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground";
                return (
                  <div key={parlay.id} className="rounded-card bg-card shadow-soft">
                    <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3">
                      <div className="text-sm font-medium">
                        {parlay.capper.name} - {parlay.legs.length}-leg parlay - {parlay.units}u
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={"text-sm font-medium " + statusColor}>{parlay.status}</span>
                        <RowDeleteButton onConfirm={deleteParlayAction.bind(null, parlay.id)} itemLabel="parlay" />
                      </div>
                    </div>
                    <div className="divide-y divide-border-subtle">
                      {parlay.legs.map((leg) => (
                        <div key={leg.id} className="flex items-center justify-between px-5 py-2.5">
                          <div>
                            <div className="text-xs font-medium text-foreground">
                              {leg.awayTeam} @ {leg.homeTeam}
                              {periodBadgeLabel(leg.period, leg.sport.name) && (
                                <span className="ml-2 rounded-full bg-purple-50 px-1.5 py-0.5 text-[10px] font-medium text-purple-600 dark:bg-purple-500/15 dark:text-purple-400">
                                  {periodBadgeLabel(leg.period, leg.sport.name)}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {formatPickLabel(leg.betDetail, leg.betType, leg.line) ?? leg.betType} -{" "}
                              {formatLegOdds(leg.odds)}
                            </div>
                          </div>
                          <LegStatusButtons legId={leg.id} status={leg.status} />
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </ThemedPage>
    </>
  );
}
