"use client";

import { useState } from "react";
import type { PickStatus } from "@prisma/client";
import { getLeagueRecordsAction } from "@/server/actions/picks";
import { LoadError } from "@/components/load-error";
import type { PickCategoryKey } from "@/server/data/stats";
import type { CapperLeagueRecords } from "@/server/data/picks";
import type { PickOddsSource } from "@/lib/odds-source";
import type { EvBadgeData } from "@/lib/ev-badge";
import type { GameFeedStatus } from "@/lib/parlay/game-over";
import type { GameLiveState } from "@/lib/parlay/game-progress";
import { OTHER_GROUP_LABEL, TOTALS_GROUP_LABEL, sortTotalsPicks } from "@/lib/pick-team-group";
import { PickCard } from "@/components/live/pick-card";
import { TeamMark } from "@/components/live/team-mark";
import { TotalsSideList } from "@/components/live/totals-side-list";
import { HeavyConsensusBadge } from "@/components/live/heavy-consensus-badge";
import { formatTeamRecord } from "@/lib/feed-team-record";
import { heavyBadgesForGame, type HeavyConsensusRate } from "@/lib/heavy-consensus";

export type ExpanderPick = {
  pickId: string;
  capperId: string;
  capperName: string;
  capperColorTag: string | null;
  capperIsFavorite: boolean;
  category: PickCategoryKey | null;
  // The game's league (sport name, e.g. "NCAAF") - names row 2 of the record
  // block ("55% (11-9) in NCAAF"). One per /live page tab.
  leagueName: string;
  // The game this pick belongs to (see live-board-picks.ts) - unused by this
  // component itself, but the Parlay Pool needs both to group/scope a pooled
  // pick by league and to label which matchup it came from, without a second
  // lookup back to the odds board.
  gameId: string;
  gameLabel: string;
  betDetail: string;
  odds: number;
  units: number;
  status: PickStatus;
  // Raw classification fields (Section 4 - src/lib/parlay/relationship-
  // classifier.ts), separate from the display-formatted betDetail above:
  // Build My Picks' conflict validation needs the pick's own betType/period/
  // line/betDetail plus its game's homeTeam/awayTeam/gameTime to call
  // describePick/classifyPair the same way the acceptance harness does.
  // gameTime is an ISO string (not a Date) so ExpanderPick stays a plain,
  // JSON-serializable object crossing the server/client boundary.
  betType: string;
  period: string;
  rawBetDetail: string | null;
  line: number | null;
  homeTeam: string;
  awayTeam: string;
  gameTime: string;
  // Which side of the matchup this pick is tied to, precomputed server-side
  // (see live/page.tsx) since classifying it needs the game's homeTeam/
  // awayTeam alongside betDetail. teamLabel is the short display name for
  // AWAY/HOME ("Pirates") - empty for OTHER, which always uses a fixed
  // fixed "Totals" / "Other markets" header instead.
  teamGroup: "AWAY" | "HOME" | "TOTALS" | "OTHER";
  teamLabel: string;
  // The team's real primary brand color (getTeamColor, computed server-side in
  // live/page.tsx from the game's sport key + full team name) for this group's
  // header dot. null for OTHER, and for any team getTeamColor can't map yet -
  // both render the neutral-gray fallback dot, no special-casing needed.
  teamColor: string | null;
  // When the capper posted this pick (ISO string, same reason as gameTime).
  // Only the Parlay Generator's Contrarian headcount reads it (a same-game
  // pick counts only if posted before the primary's game - see
  // contrarianHeadcountPasses). Optional because pooled picks persisted to
  // localStorage before this field existed won't carry it.
  datePosted?: string;
  // Where `odds` came from (lib/odds-source.ts). Read only by the Parlay
  // Generator's combined price, which marks itself an estimate when a leg's
  // price is the DEFAULTED -110 placeholder (lib/parlay/combine-odds.ts).
  // Optional for the same reason as datePosted; null on a pick stored before
  // the column existed. Missing and null both mean "unknown".
  oddsSource?: PickOddsSource | null;
  // The +EV badge (lib/ev-badge.ts evBadgeData): set only for a positive / confirmed / flipped full-game ML / spread /
  // total, null or absent for every other pick. Optional for the same reason as datePosted.
  ev?: EvBadgeData | null;
  // Pick.propMarket - set only on a player prop. classifyPickKind
  // (lib/parlay/pick-kind.ts) falls back on it for a bet type it doesn't know.
  // Optional for the same reason as datePosted.
  propMarket?: string | null;
  // The score feed's status for this pick's game when the board was read (null
  // when the feed has no row for it). Read only by the Parlay code
  // (lib/parlay/game-over.ts), which lets a live game stay on the slip until it
  // is final, postponed or cancelled. Optional like datePosted: picks stored
  // before it existed don't carry it.
  gameStatus?: GameFeedStatus | null;
  // A started game's progress and score (lib/parlay/game-progress.ts), set only by
  // the Parlay code from the score feed (generator snapshot, slip check) - the Live
  // board never sends it. Absent before kickoff and on picks stored without it.
  liveState?: GameLiveState | null;
  // A started game's live FanDuel price for this bet (lib/parlay/live-price.ts), set only by the Parlay
  // Generator's snapshot. The leg price floor caps generated legs on it; the card shows it and combines it.
  liveOdds?: number | null;
};

// Fixed AWAY -> HOME -> TOTALS -> OTHER ordering (matches how the game card
// itself always lists away over home) - TOTALS and OTHER reuse the same
// group shape with a static label instead of a per-game team name.
const TEAM_GROUP_ORDER: ExpanderPick["teamGroup"][] = ["AWAY", "HOME", "TOTALS", "OTHER"];

function ListIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path d="M3.5 5.5l1.3 1.3l2.2 -2.3" />
      <path d="M3.5 12.5l1.3 1.3l2.2 -2.3" />
      <path d="M3.5 19.5l1.3 1.3l2.2 -2.3" />
      <path d="M11 6h9.5" />
      <path d="M11 13h9.5" />
      <path d="M11 20h9.5" />
    </svg>
  );
}

export function ChevronIcon({ up }: { up: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={"h-4 w-4 shrink-0 transition-transform " + (up ? "rotate-180" : "")}
      aria-hidden="true"
    >
      <path d="M6 9l6 6l6 -6" />
    </svg>
  );
}

// `heavyRate` is the viewer's own Heavy Consensus hit rate (server/data/heavy-consensus.ts);
// null / absent shows no Heavy Consensus pill at all.
export function GamePicksExpander({
  picks,
  heavyRate = null,
  teamLogos,
  teamRecords,
}: {
  picks: ExpanderPick[];
  heavyRate?: HeavyConsensusRate | null;
  // The game's two logo URLs (from its matched score row); a missing one keeps the color dot.
  teamLogos?: { away: string | null; home: string | null };
  // Each team's overall record from the score feed ("2-9"), by team (lib/feed-team-record.ts boardTeamRecords).
  // Shown muted beside the team's name; a team with none shows nothing.
  teamRecords?: { away: string | null; home: string | null };
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<CapperLeagueRecords | null>(null);
  const [failed, setFailed] = useState(false);

  if (picks.length === 0) return null;

  async function toggle(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const next = !open;
    setOpen(next);

    if (next && data === null && !loading) await loadRecords();
  }

  async function loadRecords() {
    setLoading(true);
    setFailed(false);
    // Every pick, category or not - a null-category pick still contributes
    // its capper to the overall-streak map (the indicator shows on every
    // card), it just gets no record card back.
    const entries = picks.map((p) => ({
      capperId: p.capperId,
      leagueSport: p.leagueName,
      category: p.category,
    }));
    try {
      const result = await getLeagueRecordsAction(entries);
      // An action answered with an error page resolves empty.
      if (result) setData(result);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  function renderPickCard(p: ExpanderPick) {
    return <PickCard key={p.pickId} pick={p} records={data} loading={loading} recordsFailed={failed} selectable />;
  }

  const groups = TEAM_GROUP_ORDER.map((teamGroup) => {
    const rawPicks = picks.filter((p) => p.teamGroup === teamGroup);
    const groupPicks = teamGroup === "TOTALS" ? sortTotalsPicks(rawPicks) : rawPicks;
    const label =
      teamGroup === "TOTALS" ? TOTALS_GROUP_LABEL : teamGroup === "OTHER" ? OTHER_GROUP_LABEL : groupPicks[0]?.teamLabel;
    // Drives both the header dot and the row's background tint. TOTALS and
    // OTHER aren't real teams - TOTALS is neutral gray, OTHER is violet. A
    // real team uses its brand color, falling back to the same gray when
    // unmapped.
    const dotColor = teamGroup === "TOTALS" || teamGroup === "OTHER" ? null : groupPicks[0]?.teamColor ?? null;
    return { teamGroup, label, dotColor, violet: teamGroup === "OTHER", picks: groupPicks };
  }).filter((g) => g.picks.length > 0);
  // At most one Heavy Consensus pill per header: a team's, or Over / Under's inside Totals.
  const heavy = heavyBadgesForGame(picks, heavyRate);

  return (
    <div onClick={(e) => e.preventDefault()}>
      <button
        onClick={toggle}
        className="mt-3 flex w-full items-center gap-2 rounded-lg bg-brand-50/60 px-3 py-2.5 text-sm font-medium text-brand-700 transition hover:bg-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:hover:bg-brand-500/20"
      >
        <ListIcon />
        <span className="flex-1 text-left">
          {picks.length} pick{picks.length === 1 ? "" : "s"} on this game
        </span>
        <ChevronIcon up={open} />
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {failed && <LoadError message="Couldn't load records" onRetry={() => void loadRecords()} />}
          {groups.map((group) => (
            <div key={group.teamGroup}>
              {(group.teamGroup === "AWAY" || group.teamGroup === "HOME") && heavy[group.teamGroup] && (
                <HeavyConsensusBadge badge={heavy[group.teamGroup]!} className="mb-1" />
              )}
              <div
                className={
                  "mb-1.5 flex items-center gap-1.5 rounded-md px-2 py-1" +
                  (group.violet ? " bg-violet-500/10 dark:bg-violet-400/10" : "")
                }
                style={
                  group.violet
                    ? undefined
                    : {
                        // A subtle wash of the team's color across the whole
                        // header row - the hex plus a low-alpha suffix (~12%).
                        // TOTALS and any unmapped team use the same faint
                        // neutral-gray tint.
                        backgroundColor: group.dotColor
                          ? group.dotColor + "14"
                          : "rgb(var(--muted-foreground) / 0.10)",
                      }
                }
              >
                <TeamMark
                  logoUrl={group.teamGroup === "AWAY" ? teamLogos?.away : group.teamGroup === "HOME" ? teamLogos?.home : null}
                  sizeClass="h-4 w-4"
                  fallback={
                    <span
                      className={
                        "h-2 w-2 shrink-0 rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15" +
                        (group.violet ? " bg-violet-500 dark:bg-violet-400" : "")
                      }
                      style={group.violet ? undefined : { backgroundColor: group.dotColor ?? "rgb(var(--muted-foreground))" }}
                      aria-hidden="true"
                    />
                  }
                />
                <span className="min-w-0 truncate text-[12px] font-semibold text-foreground">{group.label}</span>
                {(() => {
                  const record = group.teamGroup === "AWAY" ? teamRecords?.away : group.teamGroup === "HOME" ? teamRecords?.home : null;
                  return record ? <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">({formatTeamRecord(record)})</span> : null;
                })()}
                <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
                  &mdash; {group.picks.length} pick{group.picks.length === 1 ? "" : "s"}
                </span>
              </div>
              {group.teamGroup === "TOTALS" ? (
                <TotalsSideList
                  picks={group.picks}
                  renderPick={renderPickCard}
                  sideBadge={(side) => heavy[side] && <HeavyConsensusBadge badge={heavy[side]!} className="mb-1 ml-1" />}
                />
              ) : (
                <div className="space-y-1.5">{group.picks.map((p) => renderPickCard(p))}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
