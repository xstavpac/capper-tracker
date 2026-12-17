import type { CSSProperties } from "react";
import { getRecordColor } from "@/server/data/stats";
import { PicksCountPill } from "@/components/live/picks-count-pill";
import { GREEN, MUTED, RED } from "@/components/dashboard/stat-card";
import { WinPctBar, WIN_PCT_TRACK } from "@/components/dashboard/win-pct-bar";

// One market's all-time record, shared by /dashboard and /live: W-L-P, the win % in the app's win/loss
// color (getRecordColor) and a thin bar of the same number. A market with no win or loss yet (nothing,
// or pushes only) has no win % to show: a neutral dash and an empty bar, never a red "0%".
// `tinted` (/live) also washes the whole card in that color - soft green with a green border at 50%
// and up, soft red with a red border below - and colors the market name to match; without it
// the card is the neutral white stat-card surface, which /dashboard dresses in the calm tile trim (`trim`).
// `onToggle` makes the card a button; `active` rings the one that is open.
// `pickCount` (/live) is today's picks in the market: the solid blue capsule under the record, or nothing
// at 0. Its row is reserved either way, so the cards in a row keep one height and their bars line up.

// The grid a set of tinted cards sits in (/live's panel and the capper page's market breakdown): two
// across on a phone, up to six from 1500px.
export const CATEGORY_GRID = "grid grid-cols-2 gap-2.5 sm:grid-cols-3 min-[1100px]:grid-cols-4 min-[1500px]:grid-cols-6";

const NEUTRAL ="bg-white shadow-[0_1px_2px_rgba(15,20,32,0.05),0_6px_18px_rgba(15,20,32,0.04)] dark:border dark:border-border dark:bg-card dark:shadow-none";
// `frost` (/live): the same win / loss / neutral meaning as frosted glass (.live-tile-* in globals.css).
const FROST = {
  green: "border live-tile-win",
  red: "border live-tile-loss",
  neutral: "border live-tile-neutral",
};
const TINT = {
  green: "border border-[#A9DFBC] bg-[#EEFAF2] dark:border-emerald-500/45 dark:bg-emerald-500/10",
  red: "border border-[#F0BCBC] bg-[#FFF1F1] dark:border-red-500/45 dark:bg-red-500/10",
};

// "+4.3u", "-2u", "0u".
function signedUnits(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return (rounded > 0 ? "+" : "") + String(rounded === 0 ? 0 : rounded) + "u";
}

// The thin win % bar lives in win-pct-bar.tsx (client-safe); re-exported for existing importers.
export { WinPctBar, WIN_PCT_TRACK };

export function CategoryCard({
  label,
  wins,
  losses,
  pushes,
  winPct,
  graded,
  tinted,
  frost,
  active,
  onToggle,
  pickCount,
  skinIndex,
  trim,
  netUnits,
}: {
  label: string;
  wins: number;
  losses: number;
  pushes: number;
  winPct: number;
  // The number of graded picks behind the record: shown as a small "N graded" line under it.
  graded?: number;
  tinted?: boolean;
  frost?: boolean;
  active?: boolean;
  onToggle?: () => void;
  pickCount?: number;
  // /live (frost): the tile's place in the grid, for the staggered fade-in of live-skin.css.
  skinIndex?: number;
  // /dashboard: the calm green / red tile trim (category-tile.css .ct-tile), green at 50% and up, red below.
  // Skin only: its edge is an inset ring, so the tile keeps its size.
  trim?: boolean;
  // The capper page's Record by stake tiles: net units won or lost, signed and in the win / loss color,
  // at the right end of the "N graded" line (shown only with `graded`).
  netUnits?: number;
}) {
  const decided = wins + losses > 0;
  const good = getRecordColor(winPct) === "green";
  // frost (/live): a slightly deeper green so the text on the green glass tile clears 5:1 (#15803D is 4.5:1 there).
  const tone = good ? (frost ? "text-[#14773A] dark:text-emerald-400" : GREEN) : RED;
  // Green / red come from category-tile.css (ct-g / ct-r), one source for both pages. /live skin
  // (components/live/live-skin.css): green / red / neutral surface and the open tile's ring.
  const ct = good ? " ct-g" : " ct-r";
  const skin = frost
    ? " lv-tile " + (tinted && decided ? (good ? "lv-g" : "lv-r") + ct : "lv-n") + (active ? " lv-on" : "")
    : trim
      ? " ct-tile" + ct
      : "";
  return (
    <div
      role={onToggle ? "button" : undefined}
      tabIndex={onToggle ? 0 : undefined}
      aria-pressed={onToggle ? Boolean(active) : undefined}
      onClick={onToggle}
      onKeyDown={
        onToggle
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onToggle();
              }
            }
          : undefined
      }
      style={frost ? ({ "--n": skinIndex ?? 0 } as CSSProperties) : undefined}
      className={
        "flex h-full flex-col rounded-2xl px-4 py-[13px] " +
        (frost
          ? FROST[tinted && decided ? (good ? "green" : "red") : "neutral"]
          : tinted && decided
            ? TINT[good ? "green" : "red"]
            : NEUTRAL + (tinted ? " border border-[#E6E8EF] dark:border-border" : "")) +
        (active ? " ring-2 ring-brand-500 dark:ring-brand-400" : "") +
        (onToggle ? " cursor-pointer select-none outline-none transition hover:brightness-[0.98] focus-visible:ring-2 focus-visible:ring-brand-400 dark:hover:brightness-110" : "") +
        skin
      }
    >
      <p className={(frost ? "lv-lab " : "") + "truncate text-[10.5px] font-semibold uppercase tracking-[0.07em] " + (tinted && decided ? tone : MUTED)}>{label}</p>
      {/* The win % drops under a long record rather than crowding it. */}
      <div className={"mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 " + (graded === undefined ? "mb-2" : "")}>
        <p className={(frost ? "lv-rec " : "") + "whitespace-nowrap text-lg font-semibold leading-[1.3] tracking-[-0.02em] tabular-nums text-foreground"}>{wins + "–" + losses + (pushes > 0 ? "–" + pushes : "")}</p>
        {decided ? (
          <p className={(frost ? "lv-pct " : "") + "text-sm font-semibold tabular-nums " + tone}>{Math.round(winPct) + "%"}</p>
        ) : (
          <p className={"text-sm font-semibold " + MUTED}>
            <span aria-hidden>—</span>
            <span className="sr-only">No win rate yet</span>
          </p>
        )}
      </div>
      {graded !== undefined && (
        <p className={"-mt-0.5 flex items-baseline justify-between gap-x-2 text-[11px] font-medium leading-4 tabular-nums " + (pickCount === undefined ? "mb-2 " : "") + MUTED}>
          <span>{graded} graded</span>
          {netUnits !== undefined && (
            <span className={"font-semibold " + (netUnits > 0 ? GREEN : netUnits < 0 ? RED : MUTED)}>{signedUnits(netUnits)}</span>
          )}
        </p>
      )}
      {pickCount !== undefined && (
        <div className="mb-2 flex h-4 items-center">
          <PicksCountPill count={pickCount} />
        </div>
      )}
      {/* Pinned to the bottom, so the bars in a row line up when one card wraps and its neighbour does not. */}
      <WinPctBar winPct={winPct} decided={decided} className={(frost ? "lv-bar " : "") + "mt-auto " + (tinted && decided ? "bg-[#0F1420]/[0.08] dark:bg-white/10" : WIN_PCT_TRACK)} />
    </div>
  );
}
