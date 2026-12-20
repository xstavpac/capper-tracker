"use client";

// The Parlay Generator's result: a navy banner ("Your parlay is ready", N legs ·
// N games · N leagues, Best / Diversified / Explore, Regenerate), the legs as
// cards strongest first, and a bottom bar (combined odds, $10 pays, Reset all,
// Send to FanDuel). Renders a GeneratedParlay (lib/parlay/generator.ts) as built -
// nothing is chosen here.
//
//   - Every leg shows its record as W-L (win %), so the sample size is in plain
//     sight. A slip pick says it's yours; a leg whose game has another leg is
//     tagged SGP.
//   - Combined odds only for a parlay with no same-game legs: legs on one game
//     aren't independent, and FanDuel prices them itself.
//   - Each leg has one action, Swap: a modal with Primary / Hedge / Partial coverage /
//     Other games tabs (legSwapOptions, generator.ts; swapRelation, swap-relation.ts) that
//     replaces that one leg. Hedge lists the picks that win every way the leg loses and ends with
//     "Unendorsed Hedge Options": the book's line on the other side, swappable as a MARKET leg (no capper, no record) while it has a price.
//   - Beside Swap, an X takes a leg out of this parlay before it is sent (here in the browser: no
//     request, the stored pick untouched). The legs left are renumbered and everything on the card -
//     legs · games · leagues, SGP tags, combined odds, the exposure notices, Send to FanDuel and the
//     My Parlays ticket - is worked out from them. "Removed" lists each one with Undo; Reset all
//     brings them all back. The last leg can't be removed.
//   - Generate / Regenerate build the card pick by pick (use-build-reveal.ts):
//     an analyzing step, then the legs one at a time, strongest first, with the
//     combined price of the legs shown so far. Presentation only - every leg and
//     price is the engine's answer.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { PICK_CATEGORY_LABELS } from "@/server/data/stats";
import type { ExpanderPick } from "@/components/live/game-picks-expander";
import { ClipboardIcon, ClockIcon, FlameIcon, ListChecksIcon, PinIcon, RefreshIcon } from "@/components/dashboard/cappers-icons";
import { headerSplit, rotationStrip } from "@/lib/parlay/combined-ui";
import { LABEL } from "@/components/parlay/parlay-controls";
import { currentOdds } from "@/lib/parlay/live-price";
import { LIVE_TARGET_NOTE } from "@/lib/parlay/include-live";
import { SendToFanDuel } from "@/components/parlay/send-to-fanduel";
import { combineOdds, decimalToAmerican, formatAmericanOdds, formatPayout, hasUsablePrice, payoutOn, type CombineLeg } from "@/lib/parlay/combine-odds";
import { ANALYZING_STATUS, easeOut, LAND_MS, ODDS_TWEEN_MS } from "@/lib/parlay/build-reveal";
import { prefersReducedMotion, type Reveal } from "@/components/parlay/use-build-reveal";
import { isGameLive, LIVE_NOTE, type GameClock } from "@/lib/parlay/game-over";
import { StartedLine } from "@/components/parlay/started-line";
import { SWAP_TAB_KEYS, type BelowGate, type EngineLeg, type GeneratedParlay, type LeagueSlice, type LegRecord, type LegSwapOptions, type SwapOption, type SwapTabKey } from "@/lib/parlay/generator";
import type { PropMarketKey } from "@/lib/prop-market-key";
import { shortNames, swapBetLabel } from "@/lib/parlay/market-lines";
import { TeamMatchup } from "@/components/teams/team-matchup";
import { SELECTION_MODES, type SelectionMode } from "@/lib/parlay/selection";
import { boardBet, type ExposureBet } from "@/lib/parlay/exposure";
import { BadgeLegend, ExposureTags, HeavyIfSentNotice, ParlaySummary } from "@/components/parlay/exposure-tags";
import { noAlternativeText, pickSummary, regenerateState, unusedLine, unusedPicks, type NoAlternativeReason } from "@/lib/parlay/subset-ui";
import {
  BELOW_GATE_GROUP,
  BELOW_GATE_TAG,
  belowGateSwapNote,
  belowGateText,
  CLEARS_GATE_GROUP,
  combinedText,
  gateGroups,
  SWAP_GAME_STARTED,
  isHot,
  leagueChips,
  leagueTagClass,
  legRecordLabel,
  MARKET_ROW_STALE_NOTE,
  MARKET_ROW_TAG,
  MARKET_SECTION_NOTE,
  MARKET_SECTION_TITLE,
  NO_CAPPER_HEDGE,
  marketLegMeta,
  marketRowMeta,
  OUTSIDE_BET_TYPES_GROUP,
  OTHER_GAMES_NOTE,
  OTHER_GAMES_SECTION,
  SAME_GAME_SECTION,
  shownHedgeMarket,
  strengthOrder,
  SWAP_EMPTY,
  SWAP_STAKE,
  SWAP_TAB_HELP,
  SWAP_TAB_LABELS,
  swapComparison,
  tabCount,
  tabRows,
  winTier,
  type PriceView,
  type WinTier,
} from "@/lib/parlay/swap-modal";

export const formatOdds = (odds: number) => (odds > 0 ? "+" : "") + odds;
export const formatGameTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const plural = (n: number) => (n === 1 ? "" : "s");
const TAG = "inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-bold";

// "50% (6–6) · Underdog spread · NFL 1–0": the capper's real record in the
// category across every league, the category, and the in-league slice
// (legRecordLabel, swap-modal.ts). A prop with a market key names its market.
// A slip pick with no category record: "· last 20 picks".
export function recordText(
  record: LegRecord | null,
  basis: EngineLeg["basis"],
  pick: Pick<ExpanderPick, "category" | "leagueName">,
  propMarket?: PropMarketKey,
  leagueSlice?: LeagueSlice
): string {
  return legRecordLabel(record, basis, pick, propMarket, leagueSlice);
}
const legRecordText = (l: EngineLeg) => recordText(l.record, l.basis, l.pick, l.propMarket, l.leagueSlice);

// ---- Win rate: the text and its bar, coloured by tier (swap-modal.ts) -------------
const TIER_TEXT: Record<WinTier, string> = {
  STRONG: "text-[#15803D] dark:text-[#4ADE80]",
  GOOD: "text-[#16A34A] dark:text-[#86EFAC]",
  LOW: "text-amber-700 dark:text-amber-400",
  NONE: "text-muted-foreground",
};
const TIER_BAR: Record<WinTier, string> = { STRONG: "bg-[#15803D]", GOOD: "bg-[#4ADE80]", LOW: "bg-amber-400", NONE: "" };

function WinRate({ leg, className = "" }: { leg: EngineLeg; className?: string }) {
  const pct = leg.record?.winPct ?? null;
  const tier = winTier(pct);
  return (
    <div data-win-tier={tier} className={"flex flex-wrap items-center gap-x-2.5 gap-y-1 " + className}>
      <p className={"text-[11.5px] font-semibold tabular-nums " + TIER_TEXT[tier]}>{legRecordText(leg)}</p>
      <div aria-hidden className="h-1 w-24 shrink-0 overflow-hidden rounded-md bg-[#E3E8F5] dark:bg-white/10">
        {pct !== null && <div className={"h-full rounded-md " + TIER_BAR[tier]} style={{ width: Math.min(100, Math.max(0, pct)) + "%" }} />}
      </div>
    </div>
  );
}

function LeagueTag({ league }: { league: string }) {
  return <span className={"rounded px-1.5 py-px text-[10px] font-bold uppercase tracking-[0.04em] " + leagueTagClass(league)}>{league}</span>;
}

// "NBA  Bulls @ Pacers  ⏱ 7:30 PM". With `teams` (a leg's card, not the Swap modal) each name opens its team
// profile (TeamLink, resolved by the full name; college stays plain text).
function GameLine({ pick, gameLabel, gameTime, teams, children }: { pick: Pick<ExpanderPick, "leagueName">; gameLabel: string; gameTime: string; teams?: Pick<ExpanderPick, "awayTeam" | "homeTeam">; children?: ReactNode }) {
  const short = teams ? shortNames(gameLabel) : null;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] font-medium text-muted-foreground">
      <LeagueTag league={pick.leagueName} />
      <span className="[overflow-wrap:anywhere]">
        {teams && short ? <TeamMatchup sportKey={pick.leagueName} away={teams.awayTeam} home={teams.homeTeam} awayLabel={short.away} homeLabel={short.home} /> : gameLabel}
      </span>
      <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
        <ClockIcon className="h-3 w-3" />
        {formatGameTime(gameTime)}
      </span>
      {children}
    </p>
  );
}

const capperLine = (pick: ExpanderPick) => (pick.category ? " · " + PICK_CATEGORY_LABELS[pick.category] : "");
const ODDS_PILL = "shrink-0 rounded-full bg-[#F1F3F7] px-2.5 py-1 text-[13px] font-semibold tabular-nums text-foreground dark:bg-white/10";

// A leg's price pill: its current price (live-price.ts) - FanDuel's live price, marked "live", when its started
// game has one, else the posted price.
function OddsPill({ pick }: { pick: { odds: number; liveOdds?: number | null } }) {
  return (
    <span data-odds-pill className={ODDS_PILL}>
      {pick.liveOdds != null && <span data-live-price className="mr-1 text-[10px] font-bold uppercase tracking-wide text-red-700 dark:text-red-300">live</span>}
      {formatOdds(currentOdds(pick))}
    </span>
  );
}
// For the combined price and the swap comparison: each leg at its current price.
const atCurrentPrice = <P extends { odds: number; liveOdds?: number | null; oddsSource?: ExpanderPick["oddsSource"] }>(p: P) =>
  p.liveOdds != null ? { ...p, odds: p.liveOdds, oddsSource: "MARKET" as const } : p;

// ---- A leg's card -------------------------------------------------------------------
// A leg just swapped in, and a leg the build just added: a brand ring that fades.
const LIT = "ring-[1.5px] ring-brand-600 bg-brand-600/[0.04] dark:ring-brand-400 dark:bg-brand-400/[0.06]";
const UNLIT = "ring-[1.5px] ring-transparent";
const ARRIVE_MOTION = "animate-leg-land transition-[background-color,box-shadow] duration-[1900ms] ease-out motion-reduce:animate-none motion-reduce:transition-none";
const LEG_CARD =
  "group relative flex items-center gap-3 rounded-[14px] border border-[#E6E8EF] bg-white px-3.5 py-3 transition-[transform,box-shadow] duration-150 hover:-translate-y-px hover:shadow-[0_6px_18px_rgba(15,20,32,0.08)] dark:border-border dark:bg-card";

// Combined (generator.ts rule 7): one of your picks - a blue-tinted border and a 3px blue inset left edge.
const MANUAL_LEG = "!border-[#c9d9f8] shadow-[inset_3px_0_0_#2f6bff] dark:!border-[#2a3a63] dark:shadow-[inset_3px_0_0_#6f9bff]";

// `combined`: the parlay was built under Fill from = Combined, so a slip leg is marked as one of your picks (pin, blue).
// `siblings`: the parlay's other shown legs, for the Heavy on one side badge.
// `sameGame`: whether another leg still on the card shares this leg's game (a removed leg no longer counts).
function LegCard({ n, leg, arrive, action, overlay, combined = false, siblings, sameGame = leg.sameGame }: { n: number; leg: EngineLeg; arrive?: boolean; action?: ReactNode; overlay?: ReactNode; combined?: boolean; siblings?: readonly ExposureBet[]; sameGame?: boolean }) {
  const { pick } = leg;
  const live = isGameLive(pick, new Date());
  // Lit from the moment it lands; the highlight starts fading once the slide-in is done.
  const [lit, setLit] = useState(Boolean(arrive));
  useEffect(() => {
    if (!arrive) return;
    const t = setTimeout(() => setLit(false), LAND_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card lands
  }, []);
  const frame = arrive ? (lit ? LIT : UNLIT) + " " + ARRIVE_MOTION : "";
  const pct = leg.record?.winPct ?? null;
  return (
    <li
      data-leg
      data-arrive={arrive ? true : undefined}
      data-manual-leg={combined && leg.source === "SLIP" ? true : undefined}
      className={LEG_CARD + " " + frame + (combined && leg.source === "SLIP" ? " " + MANUAL_LEG : "")}
      aria-busy={overlay ? true : undefined}
    >
      {overlay}
      <span className="flex h-7 w-7 shrink-0 items-center justify-center self-start rounded-full bg-banner text-xs font-bold tabular-nums text-white">{n}</span>
      <div className="min-w-0 flex-1">
        <GameLine pick={pick} gameLabel={leg.gameLabel} gameTime={leg.gameTime} teams={pick}>
          {live && <span className={TAG + " bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300"}>Live</span>}
          {sameGame && <span className={TAG + " bg-[#E6ECFF] text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"}>SGP</span>}
          {leg.source === "SLIP" && combined && (
            <span data-your-pick-tag className={TAG + " bg-[#e8efff] text-[#2f6bff] dark:bg-[#2f6bff]/20 dark:text-[#8fb0ff]"} title="One of your picks - Regenerate rotates through them">
              <PinIcon className="h-3 w-3 stroke-[2.4]" />
              Your pick
            </span>
          )}
          {leg.source === "SLIP" && !combined && (
            <span className={TAG + " bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"} title="One of your picks - in every parlay">
              <ClipboardIcon className="h-3 w-3 stroke-[2.4]" />
              Your pick
            </span>
          )}
          {leg.handSwapped && (
            <span data-swapped-tag className={TAG + " bg-brand-600/10 text-brand-700 dark:bg-brand-400/15 dark:text-brand-300"}>
              Swapped
            </span>
          )}
          {leg.belowGate && (
            <span data-below-gate-tag title={belowGateText(leg.belowGate)} className={TAG + " bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"}>
              {BELOW_GATE_TAG} · {belowGateText(leg.belowGate)}
            </span>
          )}
          {isHot(pct) && (
            <span data-hot-tag className={TAG + " bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300"}>
              <FlameIcon className="h-3 w-3" />
              Hot
            </span>
          )}
        </GameLine>
        <StartedLine game={pick} className="mt-0.5" />
        <p className="mt-0.5 text-[15px] font-bold leading-snug text-foreground [overflow-wrap:anywhere]">{pick.betDetail}</p>
        <ExposureTags bet={boardBet(pick)} siblings={siblings} className="mt-1" />
        {leg.source === "MARKET" && leg.market ? (
          // A sportsbook line swapped in from Unendorsed Hedge Options: no capper, no record.
          <p data-market-leg className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <span className={TAG + " bg-orange-500/15 text-orange-700 dark:text-orange-300"}>{MARKET_ROW_TAG}</span>
            <span className="tabular-nums">{marketLegMeta(leg.market)}</span>
            <span>· {MARKET_SECTION_NOTE}</span>
          </p>
        ) : (
          <>
            <p className="text-xs font-medium text-muted-foreground">
              <Link href={"/cappers/" + pick.capperId} className="text-foreground hover:underline">
                {pick.capperName}
              </Link>
              {capperLine(pick)}
            </p>
            <WinRate leg={leg} className="mt-1.5" />
          </>
        )}
        {live && pick.liveOdds == null && <p className="mt-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">{LIVE_NOTE}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2 self-center sm:flex-row sm:items-center">
        <OddsPill pick={pick} />
        {action}
      </div>
    </li>
  );
}

// ---- Swap one leg by hand -------------------------------------------------------------
export const SWAP_OVERLAY_MS = 750;
export const SWAP_FINDING = "Finding another eligible pick…";
export const swappingStatus = (n: number) => `Re-scoring leg ${n} · ${SWAP_FINDING}`;
// A pick from "Below your gate" says so: "Leg 3 swapped · below your gate (53% vs 55%) · Combined odds updated".
export const swappedStatus = (n: number, below?: BelowGate) => `Leg ${n} swapped · ${below ? belowGateSwapNote(below) + " · " : ""}Combined odds updated`;

function SwapArrowsIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d="M7 4L3 8l4 4" />
      <path d="M3 8h13a4 4 0 0 1 4 4" />
      <path d="M17 20l4-4-4-4" />
      <path d="M21 16H8a4 4 0 0 1-4-4" />
    </svg>
  );
}

// Light blue, solid blue on hover; an invisible 8px above and below makes the tap target 44px.
const SWAP_BUTTON =
  "relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-brand-600/10 px-3 py-1.5 text-xs font-semibold text-brand-700 transition hover:bg-brand-600 hover:text-white dark:bg-brand-400/15 dark:text-brand-300 dark:hover:bg-brand-400 dark:hover:text-[#0F1420] after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']";

function SwapButton({ n, onClick }: { n: number; onClick: () => void }) {
  return (
    <button type="button" data-swap-button onClick={onClick} aria-haspopup="dialog" aria-label={`Swap leg ${n}`} className={SWAP_BUTTON}>
      <SwapArrowsIcon className="h-3 w-3" />
      Swap
    </button>
  );
}

// Remove one leg before sending: a small round X beside Swap, the same height and tap target, neutral until hovered.
const REMOVE_LEG_BUTTON =
  "relative inline-flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full bg-[#0F1420]/[0.05] text-muted-foreground transition hover:bg-red-600 hover:text-white dark:bg-white/10 dark:hover:bg-red-500 dark:hover:text-white after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']";

function RemoveLegButton({ n, label, onClick }: { n: number; label: string; onClick: () => void }) {
  return (
    <button type="button" data-remove-leg-button onClick={onClick} aria-label={`Remove leg ${n}: ${label}`} title="Remove from this parlay" className={REMOVE_LEG_BUTTON}>
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

export const removedStatus = (n: number) => `Leg ${n} removed · Combined odds updated`;
export const REMOVED_HEADING = "Removed from this parlay";

function SwapOverlay() {
  return (
    <div data-swap-overlay className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-[14px] bg-white/90 dark:bg-card/90">
      <p className="text-xs font-semibold text-foreground">{SWAP_FINDING}</p>
      <div aria-hidden="true" className="relative h-1 w-28 overflow-hidden rounded-full bg-[#0F1420]/[0.07] dark:bg-white/10">
        <span className="absolute inset-y-0 left-0 w-1/2 animate-build-shimmer bg-gradient-to-r from-transparent via-brand-500 to-transparent" />
      </div>
    </div>
  );
}

// The tab colours: Primary blue, Hedge orange, Partial coverage green, Other games violet.
const TAB_ON: Record<SwapTabKey, string> = {
  PRIMARY: "border-brand-600 bg-brand-600 text-white dark:border-brand-500 dark:bg-brand-500",
  HEDGE: "border-orange-500 bg-orange-500 text-white",
  PARTIAL: "border-emerald-600 bg-emerald-600 text-white",
  OTHER_GAMES: "border-violet-600 bg-violet-600 text-white",
};
const TAB_COUNT_OFF: Record<SwapTabKey, string> = {
  PRIMARY: "bg-brand-600/10 text-brand-700 dark:bg-brand-400/15 dark:text-brand-300",
  HEDGE: "bg-orange-500/10 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300",
  PARTIAL: "bg-emerald-600/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  OTHER_GAMES: "bg-violet-600/10 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
};

// The Hedge tab's book row: the sportsbook's line on the exact opposite, no capper. With `leg` (a price, not stale) it
// is a radio like any other row and Update Leg swaps it in as a MARKET leg; without, it is shown and can't be chosen.
type MarketRowView = { label: string; book: string; price: number | null; asOf: string; freshness: "FRESH" | "AGED" | "STALE"; live?: boolean; moved?: string; outcome?: string; leg?: SwapOption };
function MarketHedgeRow({ row, index, selected, onSelect }: { row: MarketRowView; index: number; selected: string; onSelect: (id: string) => void }) {
  const id = row.leg?.pick.pickId;
  const on = id !== undefined && selected === id;
  const body = (
    <div className="min-w-0 flex-1">
      <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold leading-snug text-foreground [overflow-wrap:anywhere]">
        {row.label}
        <span className={TAG + " bg-orange-500/15 text-orange-700 dark:text-orange-300"}>{MARKET_ROW_TAG}</span>
      </p>
      {row.moved && <p data-swap-market-moved className="text-[11.5px] font-semibold text-amber-700 dark:text-amber-400">{row.moved}</p>}
      <p data-swap-market-meta className={"text-[11.5px] font-medium tabular-nums " + (row.freshness === "STALE" ? "text-muted-foreground/70" : "text-muted-foreground")}>
        {marketRowMeta(row, formatAmericanOdds)}
      </p>
      {row.outcome && <p className="text-[11.5px] font-semibold text-[#15803D] dark:text-[#4ADE80]">{row.outcome}</p>}
      {!id && <p data-swap-market-disabled className="text-[10.5px] font-medium text-muted-foreground">{MARKET_ROW_STALE_NOTE}</p>}
    </div>
  );
  return (
    <li data-swap-market-row data-swap-option={id} data-selectable={id ? "" : undefined}>
      {id ? (
        <label className={"flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2.5 transition " + (on ? "bg-brand-600/[0.06] dark:bg-brand-400/[0.08]" : "hover:bg-[#0F1420]/[0.025] dark:hover:bg-white/[0.04]")}>
          <input type="radio" name={"swap-leg-" + index} value={id} checked={on} onChange={() => onSelect(id)} className="h-4 w-4 shrink-0 accent-brand-600" />
          {body}
        </label>
      ) : (
        <div aria-disabled="true" className="flex cursor-not-allowed items-center gap-3 rounded-xl px-2 py-2.5 opacity-70">
          <input type="radio" disabled aria-label={row.label + " - " + MARKET_ROW_STALE_NOTE} className="h-4 w-4 shrink-0" />
          {body}
        </div>
      )}
    </li>
  );
}

// The Hedge tab's bottom section, after "Clears your gate" and "Below your gate": collapsed until tapped open, so the
// book's line is never chosen by accident. Its title and disclaimer wrap onto at most two lines at 360px.
function MarketHedgeSection({ children, count, open, onToggle }: { children: ReactNode; count: number; open: boolean; onToggle: () => void }) {
  return (
    <div data-swap-group="market" className="mt-1 border-t border-[#0F1420]/[0.06] dark:border-white/10">
      <button
        type="button"
        data-market-section-toggle
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-start justify-between gap-2 rounded-lg px-2 py-2 text-left text-[11.5px] font-semibold text-muted-foreground hover:bg-[#0F1420]/[0.025] dark:hover:bg-white/[0.04]"
      >
        <span className="min-w-0 flex-1">
          <span data-market-section-title>
            {MARKET_SECTION_TITLE} <span className="tabular-nums">({count})</span>
          </span>
          <span data-market-section-note className="block text-[10.5px] font-medium leading-snug text-muted-foreground/80">
            {MARKET_SECTION_NOTE}
          </span>
        </span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open && <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">{children}</ul>}
    </div>
  );
}
const MODAL_BUTTON = "inline-flex min-h-[40px] items-center justify-center rounded-full px-4 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45";

function PriceText({ view, tone }: { view: PriceView; tone?: string }) {
  if (view.kind === "FANDUEL") return <span className="font-semibold text-foreground">Priced at FanDuel</span>;
  if (view.kind === "UNAVAILABLE") return <span className="font-semibold text-foreground">Unavailable</span>;
  return <span className={"font-bold tabular-nums " + (tone ?? "text-foreground")}>{(view.estimated ? "≈ " : "") + formatAmericanOdds(view.american)}</span>;
}

export function SwapModal({
  n,
  leg,
  options,
  error,
  legs,
  index,
  onClose,
  onUpdate,
}: {
  n: number;
  leg: EngineLeg;
  // null with `error`: the options couldn't be worked out.
  options: LegSwapOptions | null;
  error: string | null;
  // Every leg of the parlay (the engine's order) and this one's index, for the combined price.
  legs: readonly EngineLeg[];
  index: number;
  onClose: () => void;
  onUpdate: (pickId: string) => void;
}) {
  const [tab, setTab] = useState<SwapTabKey>("PRIMARY");
  const [league, setLeague] = useState<string | null>(null);
  // The current pick, until another row is chosen.
  const [selected, setSelected] = useState<string>(leg.pick.pickId);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, []);

  // The sportsbook row: Hedge tab only, and only on a full-game ML / spread / game total leg (never a prop).
  const marketRow: MarketRowView | null = shownHedgeMarket(options, leg, tab);

  const rows = options ? tabRows(options, tab, league) : [];
  // The same-game tabs: the rows that clear the gate, then "Below your gate" (shown, greyed out until chosen).
  const groups = gateGroups(rows);
  // Other games: its rows on the leg's own game first, under "Same game", then the other games.
  const sameGameRows = groups.clears.filter((o) => o.sameGameSection);
  const sectioned = tab === "OTHER_GAMES" && sameGameRows.length > 0;
  const hedgeMarketShown = marketRow !== null;
  const [showOutside, setShowOutside] = useState(false);
  // Collapsed by default: the book's line is not a vetted pick, so picking it takes a deliberate tap.
  const [showMarket, setShowMarket] = useState(false);
  // The leg's game has started: a disabled "Game started" row in place of an empty tab.
  const startedRow = Boolean(options?.gameStarted) && tab !== "OTHER_GAMES";
  // The parlay an option would join: every leg but the one it replaces (Heavy on one side).
  const siblings = legs.filter((_, i) => i !== index).map((l) => boardBet(l.pick));
  const row = (o: SwapOption) => {
    const id = o.pick.pickId;
    const on = selected === id;
    return (
      <li key={id}>
        <label
          data-swap-option={id}
          data-below-gate={o.belowGate ? "" : undefined}
          className={
            "flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2.5 transition " +
            (on ? "bg-brand-600/[0.06] dark:bg-brand-400/[0.08]" : "hover:bg-[#0F1420]/[0.025] dark:hover:bg-white/[0.04]") +
            // A below-gate row stays greyed out until it is the one chosen.
            (o.belowGate && !on ? " opacity-60" : "")
          }
        >
          <input type="radio" name={"swap-leg-" + index} value={id} checked={on} onChange={() => setSelected(id)} className="h-4 w-4 shrink-0 accent-brand-600" />
          <div className="min-w-0 flex-1">
            {tab === "OTHER_GAMES" && <GameLine pick={o.pick} gameLabel={o.gameLabel} gameTime={o.gameTime} />}
            {tab === "OTHER_GAMES" && <StartedLine game={o.pick} className="mt-0.5" />}
            <p className="flex flex-wrap items-center gap-1.5 text-sm font-bold leading-snug text-foreground [overflow-wrap:anywhere]">
              {swapBetLabel(o.pick)}
              {o.current && (
                <span data-current-badge className={TAG + " bg-banner text-white"}>
                  Current
                </span>
              )}
            </p>
            <p className="text-[11.5px] font-medium text-muted-foreground">
              {o.pick.capperIsFavorite && (
                <span className="mr-0.5 text-[#f59e0b]" aria-label="Favorite capper">
                  ★
                </span>
              )}
              {o.pick.capperName}
              {capperLine(o.pick)}
            </p>
            <ExposureTags bet={boardBet(o.pick)} siblings={siblings} tab={tab === "HEDGE" ? "HEDGED" : tab === "PARTIAL" ? "PARTIAL" : undefined} className="mt-1" />
            {o.note && <p className="text-[11.5px] font-semibold text-[#15803D] dark:text-[#4ADE80]">{o.note}</p>}
            <WinRate leg={o} className="mt-1" />
            {o.combinedWinPct !== undefined && (
              <p data-combined-win className={"mt-0.5 text-[11.5px] font-semibold tabular-nums " + (o.belowGate ? "text-amber-700 dark:text-amber-400" : "text-foreground")}>
                {o.belowGate ? "Combined " + belowGateText(o.belowGate) : combinedText(o.combinedWinPct)}
              </p>
            )}
          </div>
          <OddsPill pick={o.pick} />
        </label>
      </li>
    );
  };
  const chosen: SwapOption | null =
    options && selected !== leg.pick.pickId
      ? ([...SWAP_TAB_KEYS.flatMap((t) => options[t]), ...(options.hedgeMarket?.leg ? [options.hedgeMarket.leg] : [])].find((o) => o.pick.pickId === selected) ?? null)
      : null;
  const priceLegs = legs.map((l) => ({ ...atCurrentPrice({ odds: l.pick.odds, liveOdds: l.pick.liveOdds, oddsSource: l.pick.oddsSource ?? null }), gameId: l.gameId }));
  const cmp = swapComparison(priceLegs, index, chosen ? { ...atCurrentPrice({ odds: chosen.pick.odds, liveOdds: chosen.pick.liveOdds, oddsSource: chosen.pick.oddsSource ?? null }), gameId: chosen.gameId } : null);
  const shown = cmp.next ?? cmp.now;
  const nextTone = cmp.direction === "UP" ? "text-[#15803D] dark:text-[#4ADE80]" : cmp.direction === "DOWN" ? "text-orange-600 dark:text-orange-400" : undefined;
  const titleId = "swap-leg-title-" + index;

  return (
    <div
      data-swap-modal-backdrop
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0F1420]/55 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-swap-modal
        className="flex max-h-[92vh] w-full max-w-[680px] flex-col overflow-hidden rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_24px_60px_rgba(3,11,41,0.35)] outline-none dark:bg-card sm:rounded-2xl sm:pb-0"
      >
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-[#0F1420]/[0.07] px-5 pb-3.5 pt-4 dark:border-white/10">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-banner text-[13px] font-bold tabular-nums text-white">{n}</span>
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="text-[17px] font-bold leading-tight text-foreground">
              Swap Leg {n}
            </h3>
            <p className="text-xs font-medium text-muted-foreground">Choose an alternative pick for this leg.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xl leading-none text-muted-foreground transition hover:bg-muted hover:text-foreground">
            ×
          </button>
        </div>

        {/* Now */}
        <div data-swap-now className="mx-5 mt-3.5 flex items-center gap-3 rounded-xl bg-[#F4F5F8] px-3.5 py-2.5 dark:bg-white/[0.06]">
          <span className="shrink-0 rounded-full bg-banner px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] text-white">Now</span>
          <div className="min-w-0 flex-1">
            <GameLine pick={leg.pick} gameLabel={leg.gameLabel} gameTime={leg.gameTime} />
            <p className="text-sm font-bold leading-snug text-foreground [overflow-wrap:anywhere]">{swapBetLabel(leg.pick)}</p>
            <p className="text-[11.5px] font-medium text-muted-foreground">
              {leg.source === "MARKET" && leg.market ? (
                <>
                  {MARKET_ROW_TAG} · {marketLegMeta(leg.market)}
                </>
              ) : (
                <>
                  {leg.pick.capperName}
                  {capperLine(leg.pick)}
                </>
              )}
            </p>
          </div>
          <OddsPill pick={leg.pick} />
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3.5">
          {/* One row, never wrapped: on a phone it scrolls sideways; from sm up the five share the width. */}
          <div
            role="tablist"
            aria-label={`Swap leg ${n} from`}
            data-swap-tablist
            className="-mx-1 flex flex-nowrap gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {SWAP_TAB_KEYS.map((key) => {
              const on = key === tab;
              const count = options ? tabCount(options, key) : 0;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  data-swap-tab={key}
                  aria-selected={on}
                  onClick={(e) => {
                    setTab(key);
                    setLeague(null);
                    e.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                  }}
                  className={
                    "flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-[13px] font-semibold transition sm:flex-1 sm:px-2 " +
                    (on ? TAB_ON[key] : "border-[#DADDE5] bg-white text-foreground hover:bg-[#0F1420]/[0.03] dark:border-border dark:bg-card")
                  }
                >
                  {SWAP_TAB_LABELS[key]}
                  <span data-swap-count className={"rounded-full px-1.5 text-[11px] font-bold tabular-nums " + (on ? "bg-white/25 text-white" : TAB_COUNT_OFF[key])}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <p data-swap-subtitle className="mt-2 text-[11.5px] font-medium text-muted-foreground">
            {SWAP_TAB_HELP[tab]}
          </p>
          {tab === "OTHER_GAMES" && options && options.OTHER_GAMES.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {leagueChips(options.OTHER_GAMES).map((c) => {
                const on = c.league === league;
                return (
                  <button
                    key={c.league ?? "ALL"}
                    type="button"
                    data-league-chip={c.league ?? "ALL"}
                    aria-pressed={on}
                    onClick={() => setLeague(c.league)}
                    className={
                      "inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition " +
                      (on ? "border-violet-600 bg-violet-600 text-white" : "border-[#DADDE5] bg-white text-foreground hover:bg-[#0F1420]/[0.03] dark:border-border dark:bg-card")
                    }
                  >
                    {c.league ?? "All"}
                    <span className="tabular-nums opacity-75">{c.count}</span>
                  </button>
                );
              })}
              <span className="ml-auto text-[11px] font-medium text-muted-foreground">{OTHER_GAMES_NOTE}</span>
            </div>
          )}
        </div>

        {/* Rows */}
        <div className="mt-2.5 min-h-[120px] flex-1 overflow-y-auto border-t border-[#0F1420]/[0.07] px-5 py-2 dark:border-white/10">
          {error ? (
            <p data-swap-error className="py-6 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : !options ? (
            <p data-swap-loading className="py-6 text-center text-sm font-medium text-muted-foreground">
              Loading alternatives…
            </p>
          ) : rows.length === 0 && !startedRow && !hedgeMarketShown ? (
            <p data-swap-empty className="py-6 text-center text-sm font-medium text-muted-foreground">
              {SWAP_EMPTY[tab]}
            </p>
          ) : (
            <div role="radiogroup" aria-label={SWAP_TAB_LABELS[tab]}>
              {groups.below.length > 0 && groups.clears.length > 0 && (
                <p data-swap-group="clears" className="px-2 pt-1 text-[10.5px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                  {CLEARS_GATE_GROUP}
                </p>
              )}
              <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
                {sectioned ? (
                  <>
                    <li data-swap-section="same-game" className="px-2 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                      {SAME_GAME_SECTION}
                    </li>
                    {sameGameRows.map(row)}
                    {groups.clears.length > sameGameRows.length && (
                      <li data-swap-section="other-games" className="px-2 pb-1 pt-3 text-[10.5px] font-bold uppercase tracking-[0.06em] text-muted-foreground">
                        {OTHER_GAMES_SECTION}
                      </li>
                    )}
                    {groups.clears.filter((o) => !o.sameGameSection).map(row)}
                  </>
                ) : (
                  groups.clears.map(row)
                )}
                {startedRow && (
                  <li data-swap-game-started>
                    <div aria-disabled="true" className="flex cursor-not-allowed items-center gap-3 rounded-xl px-2 py-2.5 opacity-60">
                      <input type="radio" disabled aria-label={SWAP_GAME_STARTED} className="h-4 w-4 shrink-0" />
                      <p className="text-sm font-semibold text-muted-foreground">{SWAP_GAME_STARTED}</p>
                    </div>
                  </li>
                )}
              </ul>
              {groups.below.length > 0 && (
                <div data-swap-group="below" className="mt-1 border-t border-[#0F1420]/[0.06] dark:border-white/10">
                  <p data-below-gate-heading className="px-2 py-2 text-[11.5px] font-semibold text-muted-foreground">
                    {BELOW_GATE_GROUP} <span className="tabular-nums">({groups.below.length})</span>
                  </p>
                  <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">{groups.below.map(row)}</ul>
                </div>
              )}
              {groups.outside.length > 0 && (
                <div data-swap-group="outside" className="mt-1 border-t border-[#0F1420]/[0.06] dark:border-white/10">
                  <button
                    type="button"
                    data-outside-bet-types-toggle
                    aria-expanded={showOutside}
                    onClick={() => setShowOutside((v) => !v)}
                    className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-[11.5px] font-semibold text-muted-foreground hover:bg-[#0F1420]/[0.025] dark:hover:bg-white/[0.04]"
                  >
                    <span>
                      {OUTSIDE_BET_TYPES_GROUP} <span className="tabular-nums">({groups.outside.length})</span>
                    </span>
                    <span aria-hidden>{showOutside ? "▾" : "▸"}</span>
                  </button>
                  {showOutside && <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">{groups.outside.map(row)}</ul>}
                </div>
              )}
              {marketRow && rows.length === 0 && !startedRow && (
                <p data-swap-no-capper-hedge className="py-3 text-center text-sm font-medium text-muted-foreground">
                  {NO_CAPPER_HEDGE}
                </p>
              )}
              {marketRow && (
                <MarketHedgeSection count={1} open={showMarket} onToggle={() => setShowMarket((v) => !v)}>
                  <MarketHedgeRow row={marketRow} index={index} selected={selected} onSelect={setSelected} />
                </MarketHedgeSection>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-[#0F1420]/[0.07] px-5 py-3.5 dark:border-white/10">
          <div data-swap-footer className="min-w-0 text-[13px] font-medium text-muted-foreground">
            <p>
              <span className="mr-2">Combined odds</span>
              <PriceText view={cmp.now} />
              {cmp.next && (
                <>
                  <span className="mx-1.5">→</span>
                  <PriceText view={cmp.next} tone={nextTone} />
                </>
              )}
            </p>
            {chosen?.belowGate && (
              <p data-swap-below-gate-note className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                This pick is {belowGateSwapNote(chosen.belowGate)}.
              </p>
            )}
            {shown.kind === "PRICED" && (
              <p className="text-xs">
                ${SWAP_STAKE} pays <span className="font-semibold text-foreground">{(shown.estimated ? "≈ " : "") + formatPayout(shown.payout)}</span>
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className={MODAL_BUTTON + " border border-[#DADDE5] bg-white text-foreground hover:bg-[#0F1420]/[0.03] dark:border-border dark:bg-card"}>
              Cancel
            </button>
            <button type="button" disabled={!chosen} onClick={() => chosen && onUpdate(chosen.pick.pickId)} className={MODAL_BUTTON + " bg-brand-600 text-white hover:bg-brand-700 dark:bg-brand-500 dark:hover:bg-brand-400"}>
              Update Leg
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- The combined price ---------------------------------------------------------------
// The parlay's price as built (lib/parlay/combine-odds.ts), with its two
// honest exceptions said in words: a leg with no price (no number at all) and
// legs at the importer's -110 placeholder (shown, marked "≈"). A parlay with
// same-game legs gets no number: FanDuel prices those together.
//
// `tween` (the pick-by-pick build): a new combined price eases from the one shown
// before (ODDS_TWEEN_MS). Only the shown decimal moves; the American odds and the
// payout are derived from it with combine-odds.ts's own helpers, and every value
// lands exactly on combineOdds()'s. Unavailable / Priced at FanDuel never tween.
function useTweenedDecimal(target: number | null, on: boolean): number | null {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (!on || target === null || from.current === null) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = from.current;
    const t0 = performance.now();
    let raf = 0;
    // performance.now(), not the frame's timestamp: the two need not share an origin.
    const step = () => {
      const k = easeOut((performance.now() - t0) / ODDS_TWEEN_MS);
      const v = k >= 1 ? target : start + (target - start) * k;
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, on]);
  return on ? shown : target;
}

const PRICE_LABEL = "text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted-foreground";

// The bottom bar's price: "Combined odds +595 · $10 pays $69.50", or why there's no number.
export function CombinedPrice({ legs: given, sameGame, tween = false }: { legs: (CombineLeg & Partial<GameClock> & { liveOdds?: number | null })[]; sameGame: boolean; tween?: boolean }) {
  // Each leg at its current price: a live leg with a live price combines at it (live-price.ts).
  const legs = given.map(atCurrentPrice);
  const combined = combineOdds(legs);
  const shownDecimal = useTweenedDecimal(!sameGame && combined.status === "AVAILABLE" ? combined.decimal : null, tween);
  // A leg on a game under way is priced as posted; its odds may have moved.
  const now = new Date();
  const isLive = (l: CombineLeg & Partial<GameClock>) => l.gameTime !== undefined && isGameLive({ gameTime: l.gameTime, gameStatus: l.gameStatus, gameId: l.gameId }, now);
  // Only a live leg still at its posted price may have moved.
  const liveNote = given.some((l) => isLive(l) && l.liveOdds == null) ? <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400">{LIVE_NOTE}</p> : null;
  if (sameGame) {
    return (
      <div className="min-w-0">
        <p className={PRICE_LABEL}>Combined odds</p>
        <p className="text-sm font-semibold text-foreground">Priced at FanDuel</p>
        <p className="text-xs font-medium text-muted-foreground">Same-game legs aren&apos;t independent, so FanDuel prices this parlay itself.</p>
        {liveNote}
      </div>
    );
  }
  if (combined.legCount === 0) return null;
  if (combined.status === "UNAVAILABLE") {
    return (
      <div className="min-w-0">
        <p className={PRICE_LABEL}>Combined odds</p>
        <p className="text-sm font-semibold text-foreground">Unavailable</p>
        <p className="text-xs font-medium text-muted-foreground">
          {combined.unavailableLegs > 0 && legs.some((l) => isLive(l) && !hasUsablePrice(l.odds))
            ? "A live leg has no price, so this parlay can't be priced - check FanDuel."
            : combined.unavailableLegs > 0
            ? `${combined.unavailableLegs} leg${plural(combined.unavailableLegs)} ${combined.unavailableLegs === 1 ? "has" : "have"} no price, so this parlay can't be priced.`
            : "This parlay's price is too large to show."}
        </p>
        {liveNote}
      </div>
    );
  }
  const approx = combined.estimated ? "≈ " : "";
  const asPosted = legs.some(isLive) ? " (as posted)" : "";
  // Mid-tween: the shown decimal, the rest derived from it. Otherwise exactly combineOdds()'s.
  const midTween = shownDecimal !== null && shownDecimal !== combined.decimal;
  const price = midTween ? { ...combined, decimal: shownDecimal, american: decimalToAmerican(shownDecimal) ?? combined.american } : combined;
  return (
    <div className="min-w-0">
      <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <dt className={PRICE_LABEL}>{(combined.estimated ? "Combined odds (estimate)" : "Combined odds") + asPosted}</dt>
        <dd className="text-[17px] font-bold tabular-nums leading-snug text-foreground">{approx + formatAmericanOdds(price.american)}</dd>
        <dt aria-hidden className="text-muted-foreground">
          ·
        </dt>
        <dd className="text-[13px] font-medium text-muted-foreground">
          ${SWAP_STAKE} pays <span className="font-semibold tabular-nums text-foreground">{approx + formatPayout(payoutOn(price, SWAP_STAKE))}</span>
        </dd>
      </dl>
      {combined.estimated && (
        <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400">
          Estimate: {combined.defaultedLegs} of {combined.legCount} leg{plural(combined.legCount)} had no posted price and{" "}
          {combined.defaultedLegs === 1 ? "is" : "are"} counted at a placeholder -110.
        </p>
      )}
      {liveNote}
    </div>
  );
}

// Your picks only with more picks than Total legs: the picks this parlay left out, one collapsed line
// ("13 picks not used this time") that opens to the list. Another Regenerate may use them.
export function UnusedPicks({ picks }: { picks: { pickId: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  if (picks.length === 0) return null;
  return (
    <div className="mb-2 text-xs font-medium text-muted-foreground">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-foreground hover:underline sm:min-h-0"
      >
        <span aria-hidden="true" className={"inline-block transition-transform " + (open ? "rotate-90" : "")}>›</span>
        {unusedLine(picks.length)}
      </button>
      {open && (
        <ul className="list-disc pl-5">
          {picks.map((p) => (
            <li key={p.pickId} className="[overflow-wrap:anywhere]">
              {p.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- The banner -----------------------------------------------------------------------
// Regenerate on navy: a white outline pill with an invisible 10px above and below (a 44px target).
const REGENERATE =
  "relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-white/35 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50 after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-['']";

export const MODE_LABELS: Record<SelectionMode, string> = { BEST: "Best", DIVERSIFIED: "Diversified", EXPLORE: "Explore" };
// One line under the banner per mode (the mode shapes Generate and Regenerate alike).
export const MODE_HELP: Record<SelectionMode, string> = {
  BEST: "Sticks closest to the top-rated picks.",
  DIVERSIFIED: "Mixes in strong alternatives each time.",
  EXPLORE: "Widest variety from the eligible pool.",
};
export const LIMITED_TITLE = (have: number, need: number) => `Only ${have} of ${need} legs clear your bar right now.`;
export const LIMITED_BODY = "Lower Minimum Capper Win Rate, widen Bet Types, or switch on more leagues to add legs. Your bar stays where you set it.";

// The banner's mode picker: a segmented control on navy, 26px tall with a 44px tap target.
function ModePicker({ value, onChange, disabled }: { value: SelectionMode; onChange: (m: SelectionMode) => void; disabled: boolean }) {
  return (
    <div role="radiogroup" aria-label="Regenerate mode" className="flex shrink-0 items-center gap-0.5 rounded-full border border-white/25 bg-white/10 p-0.5">
      {SELECTION_MODES.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={m === value}
          disabled={disabled}
          onClick={() => onChange(m)}
          className={
            "relative flex h-[22px] flex-1 items-center justify-center whitespace-nowrap rounded-full px-2 text-xs font-semibold transition disabled:opacity-50 sm:flex-none after:absolute after:inset-x-0 after:-inset-y-2.5 after:content-[''] " +
            (m === value ? "bg-white text-banner" : "text-white/80 hover:text-white")
          }
        >
          {MODE_LABELS[m]}
        </button>
      ))}
    </div>
  );
}

const sendLegs = (picks: ExpanderPick[]) =>
  picks.map((p) => ({
    pickId: p.pickId,
    betDetail: p.betDetail,
    // A MARKET leg's price (the server has no pick row to read it from).
    odds: currentOdds(p),
    gameId: p.gameId,
    gameLabel: p.gameLabel,
    // The game the leg is shown under, for the My Parlays ticket saved on the Open FanDuel tap.
    ticket: { eventId: p.gameId, leagueName: p.leagueName, homeTeam: p.homeTeam, awayTeam: p.awayTeam, gameTime: p.gameTime },
  }));

// The build's progress, on navy: the scan line (while building), the bar (revealed / total).
function BuildProgress({ revealed, total, active }: { revealed: number; total: number; active: boolean }) {
  const pct = total > 0 ? Math.round((Math.min(revealed, total) / total) * 100) : 0;
  return (
    <div data-build-progress className="mt-3">
      {active && (
        <div aria-hidden="true" className="relative mb-1.5 h-0.5 overflow-hidden rounded-full">
          <span className="absolute inset-y-0 left-0 w-1/3 animate-build-scan bg-gradient-to-r from-transparent via-[#38BDF8] to-transparent motion-reduce:hidden" />
        </div>
      )}
      <div role="progressbar" aria-label="Parlay build progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={revealed} className="h-1.5 overflow-hidden rounded-full bg-white/15">
        <div className="h-full rounded-full bg-[#38BDF8] transition-[width] duration-500 ease-out motion-reduce:transition-none" style={{ width: pct + "%" }} />
      </div>
    </div>
  );
}

// The banner's status line: the build's step, then "Leg N swapped · Combined odds updated".
function BannerStatus({ text, active }: { text: string; active: boolean }) {
  return (
    <p role="status" aria-live="polite" data-swap-status className="mt-2.5 flex items-center gap-2 text-xs font-medium text-[#BFD3FF]">
      <span aria-hidden="true" className={"h-2 w-2 shrink-0 rounded-full bg-[#38BDF8] " + (active ? "animate-pulse motion-reduce:animate-none" : "")} />
      {text}
    </p>
  );
}

// A leg still to come: the card's shape, shimmering.
function PlaceholderLeg() {
  const bar = "rounded-full bg-[#0F1420]/[0.07] dark:bg-white/10";
  return (
    <li aria-hidden="true" data-placeholder-leg className="relative flex gap-3 overflow-hidden rounded-[14px] border border-[#E6E8EF] bg-white px-3.5 py-3 dark:border-border dark:bg-card">
      <span className={"h-7 w-7 shrink-0 " + bar} />
      <div className="min-w-0 flex-1 space-y-2 py-0.5">
        <span className={"block h-2.5 w-2/5 " + bar} />
        <span className={"block h-3.5 w-3/4 " + bar} />
        <span className={"block h-2.5 w-1/3 " + bar} />
      </div>
      <span className="pointer-events-none absolute inset-y-0 left-0 w-1/2 animate-build-shimmer bg-[linear-gradient(100deg,transparent_0%,rgba(255,255,255,0.7)_50%,transparent_100%)] motion-reduce:hidden dark:bg-[linear-gradient(100deg,transparent_0%,rgba(255,255,255,0.08)_50%,transparent_100%)]" />
    </li>
  );
}

function ReadyCheck() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-[17px] w-[17px]">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

const BUILDING_TITLE = "Building your parlay";
export const READY_TITLE = "Your parlay is ready";
const scrollNearest = (el: HTMLElement | null) => el?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
export const LEGS_HEADING = "Legs · strongest first";
export const LEGS_HINT = "Swap any leg for Primary, Hedge, Partial coverage or Other-game picks";

export function GeneratorResult({
  parlay,
  reveal,
  requestedLegs,
  favoritesOnly = false,
  busy,
  noAlternative,
  unavailableTargetLabels,
  liveTargetLabels = [],
  onRegenerate,
  changedPickIds = null,
  selectionMode,
  onSelectionMode,
  onSent,
  ticketMode,
  legSwap,
  onResetAll,
}: {
  // Null only while a build is analyzing and the engine hasn't answered yet.
  parlay: GeneratedParlay | null;
  // The pick-by-pick build (use-build-reveal.ts); null: the parlay as built, all at once.
  reveal: Reveal | null;
  // Total legs, for the counter until the engine says how many it found.
  requestedLegs: number;
  // The Favorites only star was on for this build: a small pill after the title.
  favoritesOnly?: boolean;
  busy: boolean;
  // Why the last Regenerate couldn't vary the parlay (subset-ui.ts); null when it could.
  noAlternative: NoAlternativeReason | null;
  // Targeted games that are over or have left the board, by name.
  unavailableTargetLabels: string[];
  // Targeted games skipped because they started with "Include live games" off.
  liveTargetLabels?: string[];
  onRegenerate: () => void;
  // A Regenerate's parlay: the pickIds of the legs that differ from the parlay the card showed before
  // (changed-legs.ts) - only these land with the highlight. Null: a Generate, every leg lands as built.
  changedPickIds?: ReadonlySet<string> | null;
  // Best / Diversified / Explore: how Generate and Regenerate draw (the card remembers it).
  selectionMode: SelectionMode;
  onSelectionMode: (m: SelectionMode) => void;
  // The user opened FanDuel's betslip with this parlay.
  onSent: () => void;
  // The mode the Open FanDuel tap saves the ticket under in My Parlays.
  ticketMode: "STANDARD" | "YOUR_PICKS";
  // Swapping one leg by hand (the card's session, on its snapshot): a leg's swap
  // options, and replacing it with one - false when it no longer can.
  // Absent: no Swap buttons.
  legSwap?: {
    options: (legIndex: number) => LegSwapOptions;
    apply: (legIndex: number, pickId: string) => boolean;
  };
  // Put every swapped leg back (the parlay as built). Absent: no Reset all.
  onResetAll?: () => void;
}) {
  // The leg whose Swap modal is open (the engine's index).
  const [modal, setModal] = useState<number | null>(null);
  // The leg under the "Finding another eligible pick…" overlay.
  const [swapping, setSwapping] = useState<number | null>(null);
  const [swapStatus, setSwapStatus] = useState<string | null>(null);
  // The leg a hand swap just replaced: its new card lands with the build's highlight.
  const [landed, setLanded] = useState<number | null>(null);
  // Combined odds ease to the new price after an animated swap.
  const [swapTween, setSwapTween] = useState(false);
  // Legs taken out by hand before sending (the engine's indexes), in the order removed - Undo puts any one back.
  // A swap of another leg keeps them out; a rebuild or Reset all brings them back.
  const [removed, setRemoved] = useState<number[]>([]);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A parlay the card sent for another reason than this card's swap (a rebuild, Reset all) clears the swap state.
  const ownSwap = useRef(false);
  useEffect(() => {
    if (ownSwap.current) {
      ownSwap.current = false;
      return;
    }
    if (swapTimer.current) clearTimeout(swapTimer.current);
    setModal(null);
    setSwapping(null);
    setSwapStatus(null);
    setLanded(null);
    setSwapTween(false);
    setRemoved([]);
  }, [parlay]);
  useEffect(() => () => void (swapTimer.current && clearTimeout(swapTimer.current)), []);
  const cardRef = useRef<HTMLElement>(null);
  const oddsRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const phase = reveal?.phase ?? null;
  const revealed = reveal?.revealed ?? 0;

  // A build starts: the page brings the card into view. (The card is keyed per build, so this is once each.)
  useEffect(() => {
    if (reveal) cardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only
  }, []);
  // Each leg in: keep the newest leg and the combined price under it in view (page scroll).
  useEffect(() => {
    if (phase === "building" && revealed > 0) scrollNearest(oddsRef.current);
  }, [phase, revealed]);
  useEffect(() => {
    if (phase === "complete") scrollNearest(bannerRef.current);
  }, [phase]);

  // One tree for every phase, each part in a fixed place: the cards a build has landed
  // stay mounted when it completes (no second landing).
  const analyzing = !parlay || phase === "analyzing";
  const building = analyzing || phase === "building";
  const done = !building ? parlay : null;
  const legs = parlay?.legs ?? [];
  // Strongest first, worked out once per build: a hand swap or Reset all keeps every card in its place.
  const orderRef = useRef<{ key: string; order: number[] } | null>(null);
  const orderKey = parlay ? parlay.generatedKey + ":" + legs.length : "";
  if (parlay && orderRef.current?.key !== orderKey) orderRef.current = { key: orderKey, order: strengthOrder(legs) };
  const order = parlay ? orderRef.current!.order : [];
  const total = analyzing ? (reveal?.total ?? requestedLegs) : legs.length;
  const removedSet = new Set(done ? removed.filter((i) => i < legs.length) : []);
  // The legs still on the card (engine order): what is shown, priced, counted and sent.
  const keptIndexes = legs.map((_, i) => i).filter((i) => !removedSet.has(i));
  const keptLegs = keptIndexes.map((i) => legs[i]);
  const shownOrder = analyzing ? [] : building ? order.slice(0, revealed) : order.filter((i) => !removedSet.has(i));
  const shownLegs = shownOrder.map((i) => legs[i]);
  // While building: Priced at FanDuel as soon as two shown legs share a game, as the full card would be.
  const gameIds = shownLegs.map((l) => l.gameId);
  const perGame = new Map<string, number>();
  for (const id of gameIds) perGame.set(id, (perGame.get(id) ?? 0) + 1);
  const sameGame = done && removedSet.size === 0 ? done.sameGameGames > 0 : new Set(gameIds).size < gameIds.length;
  const gamesShown = done && removedSet.size === 0 ? done.gamesUsed : new Set(keptLegs.map((l) => l.gameId)).size;
  const shownPicks = shownLegs.map((l) => l.pick);
  const regenerate = done ? regenerateState(done, noAlternative) : null;
  const canSwap = Boolean(legSwap) && done !== null && swapping === null && !busy;
  const modalIndex = canSwap && modal !== null && modal < legs.length && !removedSet.has(modal) ? modal : null;
  const modalData = useMemo((): { options: LegSwapOptions | null; error: string | null } | null => {
    if (modalIndex === null || !legSwap) return null;
    try {
      return { options: legSwap.options(modalIndex), error: null };
    } catch {
      return { options: null, error: "Couldn't load alternatives for this leg - close and try again." };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the legs on screen and the leg open
  }, [modalIndex, parlay]);
  const chooseAlternative = (index: number, pickId: string) => {
    const opts = modalData?.options;
    const below = opts ? SWAP_TAB_KEYS.flatMap((t) => opts[t]).find((o) => o.pick.pickId === pickId)?.belowGate : undefined;
    setModal(null);
    const n = shownOrder.indexOf(index) + 1;
    const finish = () => {
      swapTimer.current = null;
      ownSwap.current = true;
      const ok = legSwap!.apply(index, pickId);
      if (!ok) ownSwap.current = false;
      setSwapping(null);
      setLanded(ok ? index : null);
      setSwapStatus(ok ? swappedStatus(n, below) : null);
    };
    // Reduced motion: replaced at once - no overlay, no tween.
    if (prefersReducedMotion()) {
      setSwapTween(false);
      finish();
      return;
    }
    setSwapTween(true);
    setSwapping(index);
    setSwapStatus(swappingStatus(n));
    swapTimer.current = setTimeout(finish, SWAP_OVERLAY_MS);
  };
  const arrive = reveal !== null;
  const placeholders = analyzing ? 2 : building && revealed < total ? 1 : 0;
  const notes = done
    ? [
        ...done.dropped.filter((d) => d.reason === "left_out").map((d) => `${d.label}: ${d.note}`),
        // LIMITED has its own banner for the "N of M legs" line; the targeted-game lines after it stay notes.
        ...(done.limited ? done.shortfall.slice(1) : done.shortfall),
        ...done.mixNotes,
        ...(unavailableTargetLabels.length > 0 ? [`${unavailableTargetLabels.join(", ")}: over or no longer on the board — not used.`] : []),
        ...(liveTargetLabels.length > 0 ? [`${liveTargetLabels.join(", ")}: ${LIVE_TARGET_NOTE}`] : []),
      ]
    : [];
  const leagues = new Set(keptLegs.map((l) => l.pick.leagueName)).size;
  const status = building ? (reveal?.status || ANALYZING_STATUS) : (swapStatus ?? (reveal ? `${total} of ${total} selections added` : null));
  const anySwapped = legs.some((l) => l.handSwapped);
  // The X: on a built card while nothing is mid-swap, and never on the last leg left.
  const canRemove = done !== null && swapping === null && !busy && shownOrder.length > 1;
  const removeLeg = (index: number) => {
    const n = shownOrder.indexOf(index) + 1;
    if (modal === index) setModal(null);
    setLanded(null);
    setSwapTween(false);
    setRemoved((r) => (r.includes(index) ? r : [...r, index]));
    setSwapStatus(removedStatus(n));
  };
  const undoRemove = (index: number) => {
    setRemoved((r) => r.filter((i) => i !== index));
    setSwapStatus(null);
  };
  const modalLeg = modalIndex !== null ? legs[modalIndex] : null;

  return (
    <section ref={cardRef} className="scroll-mt-4" aria-busy={busy || undefined}>
      {/* The navy banner */}
      <div className="relative overflow-hidden rounded-2xl bg-banner px-4 py-3.5 text-white shadow-[0_10px_28px_rgba(3,11,41,0.28)] sm:rounded-[20px] sm:px-5">
        {/* Phones: stacked - title, meta line, then the mode picker and Regenerate. sm and up: one row. */}
        <div className="flex flex-col gap-y-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
          <div className="flex min-w-0 items-center gap-3 sm:flex-1">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-[#3B82F6] bg-[rgba(3,11,41,0.6)] text-[#9AD8FF] shadow-[0_0_12px_rgba(59,130,246,0.6)]">
              {building ? <ListChecksIcon className="h-[17px] w-[17px] stroke-[2.2]" /> : <ReadyCheck />}
            </span>
            <div className="min-w-0">
              <h2 className="text-[17px] font-extrabold leading-tight text-white">
                {building ? BUILDING_TITLE : READY_TITLE}
                {favoritesOnly && (
                  <span data-favorites-pill className="ml-2 inline-flex items-center gap-0.5 rounded-full border border-[#f5c451] bg-[#fff7e0] px-2 py-px align-middle text-[11px] font-semibold text-[#b45309]">
                    ★ Favorites
                  </span>
                )}
              </h2>
              <p className="mt-0.5 text-xs font-medium text-[#BFD3FF]">
                {analyzing ? (
                  "Checking eligible picks against your filters"
                ) : building ? (
                  <span className="rounded-full bg-white/10 px-2 py-px tabular-nums text-white">{`${revealed} / ${total}`}</span>
                ) : (
                  <>
                    {/* Each item unbroken: a narrow line wraps between items, never inside one. */}
                    <span className="whitespace-nowrap">{`${keptLegs.length} leg${plural(keptLegs.length)}`}</span>
                    {" · "}
                    <span className="whitespace-nowrap">{`${gamesShown} game${plural(gamesShown)}`}</span>
                    {" · "}
                    <span className="whitespace-nowrap">{`${leagues} league${plural(leagues)}`}</span>
                  </>
                )}
                {analyzing && <span className="sr-only">{`0 / ${total}`}</span>}
              </p>
              {done?.combined && !building && (
                <p data-combined-split className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs font-semibold text-[#BFD3FF]">
                  <span className="inline-flex items-center gap-1 text-[#8fb4ff]">
                    <PinIcon className="h-3 w-3 stroke-[2.4]" />
                    {headerSplit(done.combined.manual, done.combined.auto).manual}
                  </span>
                  {" "}
                  <span>· {headerSplit(done.combined.manual, done.combined.auto).auto}</span>
                </p>
              )}
            </div>
          </div>
          {regenerate && (
            // Phones: the picker full width, Regenerate full width under it (side by side doesn't fit at 360px). sm and up: as before.
            <div className="flex flex-col gap-3 sm:ml-auto sm:shrink-0 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-x-2 sm:gap-y-1.5">
              <ModePicker value={selectionMode} onChange={onSelectionMode} disabled={busy} />
              <button type="button" onClick={onRegenerate} disabled={busy || regenerate.disabled} title={regenerate.hint} aria-label={"Regenerate: " + regenerate.hint} className={REGENERATE}>
                <RefreshIcon className="h-3.5 w-3.5 stroke-[2.4]" />
                {busy ? "Regenerating…" : "Regenerate"}
              </button>
            </div>
          )}
        </div>
        {reveal && <BuildProgress revealed={analyzing ? 0 : building ? revealed : total} total={total} active={building || swapping !== null} />}
        {status && <BannerStatus text={status} active={building || swapping !== null} />}
      </div>

      {done?.combined && (
        <div data-rotation-strip className="mt-2.5 rounded-[10px] border border-[#c9d9f8] bg-[#eef3ff] px-3 py-1.5 text-xs font-medium text-[#24407a] dark:border-[#2a3a63] dark:bg-[#131c33] dark:text-[#b9cbf5]">
          <p>{rotationStrip(done.combined.rotation)}</p>
          {done.combined.backfillNote && <p className="mt-0.5 font-semibold">{done.combined.backfillNote}</p>}
        </div>
      )}
      {done && <p className="mt-2.5 text-xs font-medium text-muted-foreground">{pickSummary(done)} · {MODE_HELP[selectionMode]}</p>}
      {done?.limited && (
        <div role="status" data-limited className="mt-2.5 rounded-[12px] border border-amber-300 bg-amber-50/60 px-3.5 py-2.5 dark:border-amber-800 dark:bg-amber-500/10">
          <p className="text-xs font-semibold text-foreground">{LIMITED_TITLE(done.limited.have, done.limited.need)}</p>
          <p className="mt-0.5 text-xs font-medium text-muted-foreground">{LIMITED_BODY}</p>
        </div>
      )}
      {done && noAlternative && (
        <p role="status" className="mt-2 text-xs font-medium text-muted-foreground">
          {noAlternativeText(noAlternative)}
        </p>
      )}
      {done && (
        <div className="mt-2">
          <UnusedPicks picks={unusedPicks(done)} />
        </div>
      )}
      {notes.length > 0 && (
        <div role="status" className="mt-2.5 rounded-[12px] border border-amber-300 bg-amber-50/60 px-3.5 py-2.5 dark:border-amber-800 dark:bg-amber-500/10">
          {notes.map((n) => (
            <p key={n} className="text-xs font-medium text-foreground">
              {n}
            </p>
          ))}
        </div>
      )}

      {done && <HeavyIfSentNotice className="mt-2.5" legs={keptLegs.map((l) => ({ bet: boardBet(l.pick), label: l.pick.betDetail }))} />}

      {/* The summary: only with 2+ open parlays (ParlaySummary decides), directly over the legs header. */}
      {done && <ParlaySummary className="mt-3.5 block" legs={shownLegs.map((l) => ({ bet: boardBet(l.pick), label: l.pick.betDetail }))} />}

      {/* relative: the Legend's panel drops below this row. */}
      <div className="relative mt-3.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <div className="flex items-center gap-2">
          <p className={LABEL}>{LEGS_HEADING}</p>
          <BadgeLegend />
        </div>
        {legSwap && <p className="text-[11.5px] font-medium text-muted-foreground">{LEGS_HINT}</p>}
      </div>
      <ol className="mt-2 space-y-2">
        {shownOrder.map((engineIndex, pos) => {
          const l = legs[engineIndex];
          return (
            <LegCard
              key={l.pick.pickId}
              n={pos + 1}
              leg={l}
              combined={Boolean(done?.combined ?? parlay?.combined)}
              siblings={shownOrder.filter((i) => i !== engineIndex).map((i) => boardBet(legs[i].pick))}
              sameGame={removedSet.size === 0 ? l.sameGame : (perGame.get(l.gameId) ?? 0) > 1}
              arrive={(changedPickIds ? changedPickIds.has(l.pick.pickId) : arrive) || landed === engineIndex}
              action={
                canSwap || canRemove ? (
                  <div className="flex items-center gap-1.5">
                    {canSwap && <SwapButton n={pos + 1} onClick={() => setModal(engineIndex)} />}
                    {canRemove && <RemoveLegButton n={pos + 1} label={l.pick.betDetail} onClick={() => removeLeg(engineIndex)} />}
                  </div>
                ) : undefined
              }
              overlay={swapping === engineIndex ? <SwapOverlay /> : undefined}
            />
          );
        })}
        {Array.from({ length: placeholders }, (_, i) => (
          <PlaceholderLeg key={"placeholder-" + i} />
        ))}
      </ol>
      {done && removed.some((i) => removedSet.has(i)) && (
        <div data-removed-legs className="mt-2 rounded-[12px] border border-dashed border-[#DADDE5] px-3.5 py-2 dark:border-border">
          <p className={LABEL}>
            {REMOVED_HEADING} · {removedSet.size}
          </p>
          <ul className="divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
            {removed
              .filter((i) => removedSet.has(i))
              .map((i) => (
                <li key={legs[i].pick.pickId} data-removed-leg className="flex items-center justify-between gap-3 py-0.5">
                  <p className="min-w-0 text-[13px] font-medium text-muted-foreground line-through [overflow-wrap:anywhere]">{legs[i].pick.betDetail}</p>
                  <button
                    type="button"
                    onClick={() => undoRemove(i)}
                    aria-label={"Undo removing " + legs[i].pick.betDetail}
                    className="inline-flex h-11 shrink-0 items-center rounded-full px-3 text-xs font-semibold text-foreground underline-offset-2 hover:underline sm:h-8"
                  >
                    Undo
                  </button>
                </li>
              ))}
          </ul>
        </div>
      )}

      {/* The bottom bar */}
      <div
        ref={bannerRef}
        data-parlay-complete={done && keptLegs.length > 0 ? true : undefined}
        className="mt-3 flex scroll-mb-4 flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-[14px] border border-[#E6E8EF] bg-white px-4 py-3 dark:border-border dark:bg-card"
      >
        <div ref={oddsRef} className="min-w-0 flex-1 scroll-mb-4">
          <CombinedPrice legs={shownPicks} sameGame={sameGame} tween={arrive || swapTween} />
        </div>
        {done && keptLegs.length > 0 && (
          <div className="flex flex-wrap items-start justify-end gap-2">
            {onResetAll && (
              <button
                type="button"
                onClick={() => {
                  // Removed legs come back; swapped legs go back to the build (only when there are any).
                  setRemoved([]);
                  setSwapStatus(null);
                  if (anySwapped) onResetAll();
                }}
                disabled={(!anySwapped && removedSet.size === 0) || swapping !== null}
                className="inline-flex h-10 items-center rounded-full border border-[#DADDE5] bg-white px-4 text-[13px] font-semibold text-foreground transition hover:bg-[#0F1420]/[0.03] disabled:cursor-not-allowed disabled:opacity-45 dark:border-border dark:bg-card"
              >
                Reset all
              </button>
            )}
            <SendToFanDuel legs={sendLegs(keptLegs.map((l) => l.pick))} onOpened={onSent} ticketMode={ticketMode} />
          </div>
        )}
      </div>

      {modalLeg && modalData && (
        <SwapModal
          key={modalIndex! + ":" + modalLeg.pick.pickId}
          n={shownOrder.indexOf(modalIndex!) + 1}
          leg={modalLeg}
          options={modalData.options}
          error={modalData.error}
          legs={keptLegs}
          index={keptIndexes.indexOf(modalIndex!)}
          onClose={() => setModal(null)}
          onUpdate={(pickId) => chooseAlternative(modalIndex!, pickId)}
        />
      )}
    </section>
  );
}
