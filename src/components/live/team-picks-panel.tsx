"use client";

import { useEffect, useState, type CSSProperties, type Ref } from "react";
import { getLeagueRecordsAction } from "@/server/actions/picks";
import type { CapperLeagueRecords } from "@/server/data/picks";
import { PickCard } from "@/components/live/pick-card";
import { TeamMark } from "@/components/live/team-mark";
import { TeamLink } from "@/components/teams/team-link";
import { TotalsSideList } from "@/components/live/totals-side-list";
import { orderTeamSections, placeNonTeamSections, type GridLiveGamePanelData, type GridLiveTeamSideData } from "@/components/live/grid-live-team-panel-data";
import { LiveProgressBar } from "@/components/live/live-progress-bar";
import type { LiveGameProgress } from "@/lib/live-game-progress";
import { LocalGameTime } from "@/components/local-game-time";
import { LoadError } from "@/components/load-error";
import { PicksCountPill } from "@/components/live/picks-count-pill";
import { formatTeamRecord } from "@/lib/feed-team-record";
import { TargetGameCheckbox } from "@/components/parlay/target-game-checkbox";
import type { SlipGame } from "@/components/parlay/parlay-pool-context";
import type { GameClock } from "@/lib/parlay/game-over";
import { GameNavRow } from "@/components/live/game-nav-row";
import { ParlaySlipNavButton } from "@/components/parlay/parlay-slip-button";
import { HeavyConsensusBadge } from "@/components/live/heavy-consensus-badge";
import { heavyBadgesForGame, type HeavyBadge, type HeavyConsensusRate } from "@/lib/heavy-consensus";

// Grid Live's fixed detail panel - shows BOTH teams' picks at once,
// stacked in one card, unlike GamePicksExpander (which lists AWAY/HOME/OTHER
// all at once when opened, but only for one game card at a time inline in
// the board). Deliberately not built on top of GamePicksExpander: that
// component's whole shape is "expand to reveal every group", the opposite of
// what a fixed side panel needs. It shares the pick-card itself with
// GamePicksExpander via the PickCard component (pick-card.tsx) rather than
// re-deriving any of that markup - a new, purpose-built layout around one
// shared card component, not a parallel calculation.
//
// A capper's category record is fetched here (not upstream) for the same
// reason GamePicksExpander defers it to expand-time: it requires each
// capper's full pick history and would be wasteful to compute for every game
// on the board just because Grid Live is open. Each team section fetches
// its own records independently, re-fetched whenever that team's pick set
// changes (a game switch) - see the useEffect key below.

// One team's section within the combined panel: header (color dot, name,
// pick count) plus its pick list or empty-state. Fetches its own capper
// records independently of the other team's section so one team's picks
// rendering isn't blocked on the other team's record fetch.
function TeamPickSection({
  teamLabel,
  teamColor,
  teamLogoUrl,
  teamRecord,
  profile,
  picks,
  tone,
  headerRef,
  orderClass,
  splitBySide = false,
  heavy,
}: GridLiveTeamSideData & {
  headerRef?: Ref<HTMLDivElement>;
  orderClass: string;
  splitBySide?: boolean;
  // Heavy Consensus pills: a team section's own, or Totals' Over / Under (see GameDetailPanel).
  heavy?: { team?: HeavyBadge; OVER?: HeavyBadge; UNDER?: HeavyBadge };
}) {
  const violet = tone === "violet";
  const [loading, setLoading] = useState(false);
  const [records, setRecords] = useState<CapperLeagueRecords | null>(null);
  const [failed, setFailed] = useState(false);
  // Bumped by Retry: the same picks are asked for again.
  const [attempt, setAttempt] = useState(0);

  const picksKey = picks.map((p) => p.pickId).join(",");

  // The header's logo (or dot) and name: one TeamLink for a team, plain for Totals / Other. self-center keeps the
  // mark centred while the name and the record share a baseline.
  const identity = (
    <>
      <TeamMark
        logoUrl={teamLogoUrl}
        sizeClass="h-6 w-6 self-center"
        fallback={
          <span
            className={
              "h-2.5 w-2.5 shrink-0 self-center rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15" +
              (violet ? " bg-violet-500 dark:bg-violet-400" : "")
            }
            style={violet ? undefined : { backgroundColor: teamColor ?? "rgb(var(--muted-foreground))" }}
            aria-hidden="true"
          />
        }
      />
      <span className="min-w-0 truncate text-sm font-semibold text-foreground">{teamLabel}</span>
    </>
  );
  const identityClass = "flex min-w-0 items-baseline gap-2";

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    if (picks.length === 0) {
      setRecords(null);
      return;
    }
    setLoading(true);
    setRecords(null);
    const entries = picks.map((p) => ({ capperId: p.capperId, leagueSport: p.leagueName, category: p.category }));
    // No result counts as a failure too: an action answered with an error page resolves empty.
    getLeagueRecordsAction(entries).then(
      (result) => {
        if (cancelled) return;
        if (result) setRecords(result);
        else setFailed(true);
        setLoading(false);
      },
      () => {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      }
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- picksKey stands in for picks (array identity changes every render otherwise)
  }, [picksKey, attempt]);

  return (
    // One tinted box per group: a wash of the team's color (same hex + low-alpha formula as
    // GamePicksExpander's team-group header), neutral gray for Totals or an unmapped team, violet for
    // Other markets. orderClass is the group's place in the single-column (mobile) order - see
    // GameDetailPanel.
    <div
      className={
        orderClass +
        " lv-team mb-3 rounded-[14px] border p-2.5 " +
        (violet ? "border-[#E7DDFA] bg-[#FAF7FF]/60 dark:border-violet-500/30 dark:bg-violet-500/[0.06]" : teamColor ? "dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" : "border-[#E3E6EE]/70 bg-[#F5F6FA]/50 dark:border-border dark:bg-white/[0.04]")
      }
      // --bar: the accent bar and glow of live-skin.css, in the group's own colour.
      style={{ ...(!violet && teamColor ? { backgroundColor: teamColor + "0D", borderColor: teamColor + "38" } : {}), "--bar": violet ? "#8b5cf6" : (teamColor ?? "#94a3b8") } as CSSProperties}
    >
      {heavy?.team && <HeavyConsensusBadge badge={heavy.team} className="mb-1 ml-1" />}
      <div
        ref={headerRef}
        // -1 so this is never in the tab sequence itself but IS a valid
        // target for the .focus() call GridLiveBoard's desktop auto-scroll
        // makes after scrolling the leading section's header into view
        // (only the leading section is ever passed a headerRef - see
        // GameDetailPanel below). outline-none + focus-visible: rather than
        // focus: means a mouse-click-triggered focus (the common case,
        // since selecting a game is a click) shows no ring, while a
        // keyboard-triggered selection still gets one.
        tabIndex={-1}
        className="mb-2 flex scroll-mt-4 items-center gap-2 rounded-md px-1 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          {profile ? (
            // Keyed by the team: a game switch gets a fresh link, never the last team's.
            <TeamLink key={profile.name} sportKey={profile.sportKey} name={profile.name} className={identityClass}>
              {identity}
            </TeamLink>
          ) : (
            <span className={identityClass}>{identity}</span>
          )}
          {teamRecord && <span className="shrink-0 whitespace-nowrap text-xs font-medium tabular-nums text-[#5B6275] dark:text-muted-foreground">({formatTeamRecord(teamRecord)})</span>}
        </span>
        <span className="shrink-0 text-xs font-medium text-[#5B6275] dark:text-muted-foreground">
          {picks.length} pick{picks.length === 1 ? "" : "s"}
        </span>
      </div>

      {failed && picks.length > 0 && (
        <div className="mb-2">
          <LoadError message="Couldn't load records" onRetry={() => setAttempt((a) => a + 1)} />
        </div>
      )}

      {picks.length === 0 ? (
        <p className="py-4 text-center text-[13px] font-medium text-muted-foreground">
          {teamLogoUrl && <TeamMark logoUrl={teamLogoUrl} fallback={null} sizeClass="mr-1.5 inline-block h-4 w-4 align-text-bottom" />}
          No logged picks for {teamLabel}.
        </p>
      ) : splitBySide ? (
        // Totals only: Over and Under as two labelled blocks in this one column.
        <TotalsSideList
          picks={picks}
          renderPick={(pick) => <PickCard key={pick.pickId} pick={pick} records={records} loading={loading} recordsFailed={failed} selectable />}
          sideBadge={(side) => heavy?.[side] && <HeavyConsensusBadge badge={heavy[side]!} className="mb-1 ml-1" />}
        />
      ) : (
        <div className="space-y-1.5">
          {picks.map((pick) => (
            <PickCard key={pick.pickId} pick={pick} records={records} loading={loading} recordsFailed={failed} selectable />
          ))}
        </div>
      )}
    </div>
  );
}

// One side of the panel's "Away @ Home" line: logo + name, opening the team's profile.
function MatchupTeam({ side }: { side: GridLiveTeamSideData }) {
  const content = (
    <>
      {side.teamLogoUrl && <TeamMark logoUrl={side.teamLogoUrl} fallback={null} sizeClass="mr-1.5 inline-block h-5 w-5 align-text-bottom" />}
      {side.teamLabel}
    </>
  );
  if (!side.profile) return content;
  return (
    <TeamLink key={side.profile.name} sportKey={side.profile.sportKey} name={side.profile.name}>
      {content}
    </TeamLink>
  );
}

// `progress` is this panel's own copy of the selected game's live-progress
// read (see lib/live-game-progress.ts) - null whenever the game isn't live
// or the sport/state isn't covered yet, in which case nothing renders here.
// This is the ONLY place mobile ever shows live progress - GridLiveGameList
// deliberately withholds it from the collapsed list rows below `lg:` (see
// that file), so on mobile this panel (which only appears once a game is
// tapped - the "clicked/expanded state") is where it has to live.
export function GameDetailPanel({
  data,
  commenceTime,
  pickCount,
  progress,
  firstHeaderRef,
  slipGame,
  heavyRate = null,
  nav,
}: {
  data: GridLiveGamePanelData;
  // The viewer's own Heavy Consensus hit rate; null / absent shows no pill.
  heavyRate?: HeavyConsensusRate | null;
  // The game as the Parlay slip names it, for "Target game" in slip mode.
  slipGame?: SlipGame & GameClock;
  // The selected game's start and its total matched picks (every group), for the panel's header -
  // both read from what GridLiveBoard already holds for the game list.
  commenceTime: string;
  pickCount: number;
  progress?: LiveGameProgress | null;
  // Desktop's auto-scroll-to-picks target (see grid-live-board.tsx) - the
  // leading team section's header, whichever team that is per
  // orderTeamSections, since that's the first thing under the progress bar a
  // clicked-in-from-far-down-the-list user should land on. Only wired up on
  // desktop; mobile already has its own scroll-to-panel behavior and doesn't
  // pass this.
  firstHeaderRef?: Ref<HTMLDivElement>;
  // Prev / Next game row pinned at the card's top; absent = no row.
  nav?: { index: number; total: number; onPrev: () => void; onNext: () => void };
}) {
  const [first, second] = orderTeamSections(data.away, data.home);
  // One game's Heavy Consensus pills, from every group's picks (the same picks the sections show).
  const heavy = heavyBadgesForGame([...data.away.picks, ...data.home.picks, ...data.totals.picks, ...data.other.picks], heavyRate);
  const teamHeavy = (side: typeof first) => ({ team: side === data.away ? heavy.AWAY : heavy.HOME });
  const placement = placeNonTeamSections(first.picks.length, second.picks.length, data.totals.picks.length, data.other.picks.length);
  const column = (side: "left" | "right") => (
    <div className="contents min-[1200px]:block min-[1200px]:min-w-0">
      {side === "left" ? (
        <TeamPickSection key="first" {...first} headerRef={firstHeaderRef} orderClass="order-1" heavy={teamHeavy(first)} />
      ) : (
        <TeamPickSection key="second" {...second} orderClass="order-2" heavy={teamHeavy(second)} />
      )}
      {placement.totals === side && <TeamPickSection key="totals" {...data.totals} orderClass="order-3" splitBySide heavy={{ OVER: heavy.OVER, UNDER: heavy.UNDER }} />}
      {placement.other === side && <TeamPickSection key="other" {...data.other} orderClass="order-4" />}
    </div>
  );
  return (
    <section className="live-panel lv-gpanel lv-late rounded-[18px] border p-3.5">
      {nav && <GameNavRow {...nav} slip={<ParlaySlipNavButton />} />}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          <MatchupTeam side={data.away} /> @ <MatchupTeam side={data.home} />
        </h2>
        <p className="flex shrink-0 items-center gap-2 text-xs font-medium text-[#5B6275] dark:text-muted-foreground">
          <LocalGameTime date={commenceTime} options={{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }} />
          <PicksCountPill count={pickCount} />
        </p>
        {slipGame && <TargetGameCheckbox game={slipGame} />}
      </div>
      {progress && <LiveProgressBar pct={progress.pct} label={progress.label} />}
      {/* The groups (leading team, other team, then Totals and Other markets - the same TOTALS and
          OTHER groups GamePicksExpander shows, each hidden when empty). On desktop, two columns that
          stack independently: the leading team heads the left one, the other team the right, and
          Totals / Other markets sit under whichever is shorter (placeNonTeamSections) - no shared row
          heights, so a short team never leaves a gap waiting for the tall one to end. Below 1200px the
          two column wrappers are display: contents, so every group is a direct item of the one-column
          grid and the order-N classes put them back in the fixed order whichever column holds them.
          Two columns start at 1200px rather than lg: because from lg: the app sidebar and the Games
          list sit beside this panel, leaving it ~290px at 1024 (two 140px columns); 1200px is where
          each column reaches the ~230px a pick card needs. Groups are spaced by their own bottom
          margin (hence gap-x only); -mb-3 takes the last one's back. */}
      <div className="-mb-3 mt-3 grid grid-cols-1 items-start gap-x-3 min-[1200px]:grid-cols-2">
        {column("left")}
        {column("right")}
      </div>
    </section>
  );
}
