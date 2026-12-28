// The loading.tsx skeletons for the four main tabs: what each page shows between the tab click and
// the server's answer. Each one is the page's own frame - the real banner, the same wrapper, grids and
// card surfaces - with pulsing bars where the numbers go, so nothing changes look when the page lands.
// No data, no hooks: a skeleton must render without waiting for anything.
//
// Where a skeleton copies a grid or a surface from a page component, change both together.
import type { ReactNode } from "react";
import { PageBanner } from "@/components/dashboard/page-banner";
import { ThemedPage } from "@/components/dashboard/themed-page";
import { TINTS } from "@/components/dashboard/panel-shell";
import { CATEGORY_GRID } from "@/components/dashboard/category-card";
import { SHELL_CONTAINER } from "@/components/layout/shell";
import { LIVE_PILL_ROW } from "@/components/live/live-pill-styles";

const FILL = "animate-pulse bg-[#0F1420]/[0.07] motion-reduce:animate-none dark:bg-white/10";
// The stat and category cards' white surface (stat-card.tsx).
const CARD = "rounded-2xl bg-white shadow-[0_1px_2px_rgba(15,20,32,0.05),0_6px_18px_rgba(15,20,32,0.04)] dark:border dark:border-border dark:bg-card dark:shadow-none";
const PANEL = "rounded-[18px] border " + TINTS.neutral.card;
const LIVE_PANEL = "live-panel rounded-[18px] border";

function Bar({ className }: { className: string }) {
  return <span className={"block rounded-md " + FILL + " " + className} />;
}

const times = (n: number, render: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => render(i));

// Announced once to screen readers. Placed last, so the page's vertical rhythm is unchanged.
function Status({ page }: { page: string }) {
  return (
    <p role="status" className="sr-only">
      Loading {page}…
    </p>
  );
}

function StatCardSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={CARD + " flex min-h-[86px] items-center gap-3 px-4 py-[13px] max-sm:px-3 max-sm:py-2.5 " + className}>
      <span className={"h-10 w-10 shrink-0 rounded-full max-sm:h-[22px] max-sm:w-[22px] " + FILL} />
      <div className="min-w-0 flex-1 space-y-2">
        <Bar className="h-2.5 w-20 max-w-full" />
        <Bar className="h-5 w-24 max-w-full" />
        <Bar className="h-2.5 w-28 max-w-full" />
      </div>
    </div>
  );
}

// A panel: the header's icon and title, then `rows` lines.
function PanelSkeleton({ rows, surface = PANEL, className = "" }: { rows: number; surface?: string; className?: string }) {
  return (
    <div className={surface + " p-3.5 " + className}>
      <div className="flex items-center gap-3">
        <span className={"h-[26px] w-[26px] shrink-0 rounded-full " + FILL} />
        <Bar className="h-3.5 w-36" />
      </div>
      <div className="mt-4 space-y-4">
        {times(rows, (i) => (
          <div key={i} className="flex items-center justify-between gap-6">
            <Bar className="h-3 w-1/2" />
            <Bar className="h-3 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <>
      <PageBanner variant="dashboard" title="Dashboard" motto="TRACK · COMPARE · DECIDE" />
      <ThemedPage>
        <div className="grid auto-rows-fr grid-cols-1 gap-3.5 sm:grid-cols-2 md:grid-cols-1 min-[900px]:grid-cols-2 min-[1100px]:grid-cols-3 min-[2070px]:grid-cols-6">
          {times(6, (i) => (
            <StatCardSkeleton key={i} />
          ))}
        </div>
        <section className="space-y-2 pt-1">
          <Bar className="h-4 w-40" />
          <div className="grid grid-cols-2 gap-3.5 min-[1100px]:grid-cols-3 min-[1700px]:grid-cols-6">
            {times(6, (i) => (
              <div key={i} className={CARD + " space-y-2.5 px-4 py-[13px]"}>
                <Bar className="h-2.5 w-20 max-w-full" />
                <Bar className="h-5 w-24 max-w-full" />
                <Bar className="h-1 w-full" />
              </div>
            ))}
          </div>
        </section>
        <div className="grid grid-cols-1 items-start gap-3.5 min-[1100px]:grid-cols-2 min-[1500px]:grid-cols-3">
          {times(6, (i) => (
            <PanelSkeleton key={i} rows={5} className="min-h-[300px] min-[1100px]:min-h-[340px]" />
          ))}
        </div>
        <div className={PANEL + " p-3.5"}>
          <Bar className="h-3.5 w-32" />
          <Bar className="mt-4 h-64 w-full" />
        </div>
        <PanelSkeleton rows={6} />
        <Status page="Dashboard" />
      </ThemedPage>
    </>
  );
}

export function PicksSkeleton() {
  return (
    <>
      <PageBanner variant="picks" title="Picks" motto="EVERY PICK · EVERY RESULT" />
      <ThemedPage>
        {/* The date navigator. */}
        <div className="flex h-[34px] items-center gap-3">
          <span className={"h-[34px] w-[34px] rounded-[10px] " + FILL} />
          <Bar className="h-4 w-44" />
          <span className={"h-[34px] w-[34px] rounded-[10px] " + FILL} />
        </div>
        <div className="grid auto-rows-fr grid-cols-2 gap-3.5 md:grid-cols-3 min-[1100px]:grid-cols-5">
          {times(5, (i) => (
            <StatCardSkeleton key={i} className={i === 4 ? "max-sm:col-span-2" : ""} />
          ))}
        </div>
        {/* Momentum: the number on the left, the chart beside it. */}
        <div className={PANEL + " flex flex-wrap gap-x-7 gap-y-4 px-5 py-5 sm:px-6"}>
          <div className="min-w-[200px] flex-1 space-y-5 sm:flex-none sm:basis-[230px]">
            <Bar className="h-5 w-40" />
            <Bar className="h-12 w-36" />
          </div>
          <Bar className="h-44 min-w-[220px] flex-[3]" />
        </div>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 min-[1100px]:grid-cols-3">
          {times(3, (i) => (
            <PanelSkeleton key={i} rows={5} className={i === 2 ? "sm:max-[1099px]:col-span-2" : ""} />
          ))}
        </div>
        {/* The filter chips. */}
        <div className="flex flex-wrap gap-2">
          {times(5, (i) => (
            <span key={i} className={"h-[34px] w-24 rounded-full " + FILL} />
          ))}
        </div>
        <div className={PANEL}>
          <div className="px-4 py-3 sm:px-5">
            <Bar className="h-3 w-28" />
          </div>
          <div className="divide-y divide-[#0F1420]/[0.06] border-t border-[#0F1420]/[0.06] dark:divide-white/10 dark:border-white/10">
            {times(6, (i) => (
              <div key={i} className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
                <div className="min-w-0 flex-1 space-y-2">
                  <Bar className="h-3.5 w-2/5" />
                  <Bar className="h-2.5 w-3/5" />
                </div>
                <span className={"h-6 w-16 rounded-full " + FILL} />
              </div>
            ))}
          </div>
        </div>
        <Status page="Picks" />
      </ThemedPage>
    </>
  );
}

export function CappersSkeleton() {
  return (
    <>
      <PageBanner variant="cappers" title="Cappers" motto="EVERY CAPPER · EVERY RECORD">
        {/* Where the time tabs sit, so the banner keeps its height. */}
        <span className="block h-[30px] w-full max-w-[360px] self-start rounded-full border border-[color:var(--bv-pill-border)] bg-[var(--bv-pill-bg)]" />
      </PageBanner>
      <ThemedPage>
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5 md:grid-cols-1 min-[900px]:grid-cols-2 min-[1100px]:grid-cols-6 min-[1500px]:grid-cols-5">
          {times(5, (i) => (
            <StatCardSkeleton
              key={i}
              className={i < 3 ? "min-[1100px]:max-[1499px]:col-span-2" : "min-[1100px]:max-[1499px]:col-span-3" + (i === 4 ? " max-sm:col-span-2" : "")}
            />
          ))}
        </div>
        <div className="grid grid-cols-1 items-stretch gap-3.5 min-[1100px]:grid-cols-2 min-[1500px]:grid-cols-3">
          <PanelSkeleton rows={5} className="min-h-[300px]" />
          <PanelSkeleton rows={5} className="min-h-[300px]" />
          <PanelSkeleton rows={5} className="min-h-[300px] min-[1100px]:max-[1499px]:col-span-2" />
        </div>
        <div className="space-y-6 pt-2.5">
          {/* Standout Cappers. */}
          <div className="rounded-card border border-border bg-card p-4 sm:p-5">
            <Bar className="h-4 w-40" />
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {times(4, (i) => (
                <div key={i} className="space-y-3 rounded-card border border-border p-4">
                  <Bar className="h-3.5 w-28" />
                  <Bar className="h-3 w-20" />
                  <Bar className="h-8 w-full" />
                </div>
              ))}
            </div>
          </div>
          {/* The leaderboard. */}
          <div className="rounded-card bg-card p-5 shadow-soft">
            <Bar className="h-4 w-44" />
            <Bar className="mt-4 h-10 w-full" />
            <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
              {times(4, (i) => (
                <Bar key={i} className="h-9 w-full" />
              ))}
            </div>
            <div className="mt-4 space-y-5">
              {times(8, (i) => (
                <div key={i} className="flex items-center justify-between gap-6">
                  <Bar className="h-3.5 w-2/5" />
                  <Bar className="h-3.5 w-1/4" />
                </div>
              ))}
            </div>
          </div>
        </div>
        <Status page="Cappers" />
      </ThemedPage>
    </>
  );
}

// A loading.tsx cannot read the URL on the server, so no league or view is lit here and the board is
// drawn as Grid, the default view.
export function LiveSkeleton() {
  const pill = (i: number) => <span key={i} className={"h-[46px] w-[104px] flex-none rounded-full " + FILL} />;
  return (
    <>
      <PageBanner variant="live" title="Live" motto="EVERY GAME · EVERY SCORE" />
      {/* The league pills and the view toggle: live-banner.tsx's wrapper and live-banner-row.tsx's rows. */}
      <div className="live-row-bg -mx-4 flow-root md:-mx-8">
        <div className={SHELL_CONTAINER + " mb-4 mt-3.5 lg:mb-[18px] lg:mt-1.5"}>
          <div className="flex max-w-full flex-col gap-[14px] md:flex-row md:flex-wrap md:items-center md:gap-x-3 md:gap-y-[10px] lg:flex-nowrap">
            <div className="flex flex-col gap-[14px] md:flex-row md:flex-wrap md:gap-2 lg:min-w-0 lg:flex-nowrap lg:overflow-hidden">
              <div className={LIVE_PILL_ROW + " md:contents"}>{times(5, pill)}</div>
              <div className={LIVE_PILL_ROW + " md:contents"}>{times(2, pill)}</div>
            </div>
            <div className={LIVE_PILL_ROW + " md:!m-0 md:!ml-auto md:!overflow-visible md:!p-0 md:flex-none md:items-center md:gap-3"}>
              <span className={"h-[46px] w-[124px] flex-none rounded-full " + FILL} />
              <span className={"h-[46px] w-[160px] flex-none rounded-full " + FILL} />
            </div>
          </div>
        </div>
      </div>
      <ThemedPage frost>
        {/* The Market Pulse card (live-pulse-chart.tsx), in the slot the page puts it: header and toggles, the stat
            column beside the chart, then the League Breakdown row. */}
        <div data-pulse-skeleton="" className="mb-4 space-y-4">
          <div className={LIVE_PANEL + " p-4 sm:p-5"}>
            <div className="flex items-center gap-3">
              <span className={"h-8 w-8 shrink-0 rounded-lg " + FILL} />
              <Bar className="h-3.5 w-28" />
              <span className={"ml-auto h-8 w-[110px] flex-none rounded-full " + FILL} />
            </div>
            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(300px,27fr)_minmax(0,73fr)]">
              <div className="space-y-3">
                <div className={"h-[132px] rounded-[18px] " + FILL} />
                <div className="grid grid-cols-2 gap-3">
                  {times(4, (i) => (
                    <div key={i} className={"h-[104px] rounded-2xl " + FILL} />
                  ))}
                </div>
              </div>
              <div className={"h-[340px] rounded-[18px] md:h-[390px] " + FILL} />
            </div>
          </div>
          <div className={LIVE_PANEL + " p-4 sm:p-5"}>
            <Bar className="h-3.5 w-36" />
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {times(5, (i) => (
                <div key={i} className={"h-[132px] rounded-[16px] " + FILL} />
              ))}
            </div>
          </div>
        </div>
        {/* Record by category. */}
        <div className={LIVE_PANEL + " p-3.5"}>
          <div className="flex items-center gap-3">
            <span className={"h-[26px] w-[26px] shrink-0 rounded-full " + FILL} />
            <Bar className="h-3.5 w-48" />
          </div>
          <div className={"mt-3.5 " + CATEGORY_GRID}>
            {times(6, (i) => (
              <div key={i} className="live-tile-neutral space-y-2.5 rounded-2xl border px-4 py-[13px]">
                <Bar className="h-2.5 w-20 max-w-full" />
                <Bar className="h-5 w-24 max-w-full" />
                <Bar className="h-1 w-full" />
              </div>
            ))}
          </div>
        </div>
        {/* The Grid board: grid-live-board.tsx's columns. */}
        <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)] min-[1500px]:grid-cols-[minmax(0,380px)_minmax(0,1fr)] min-[1700px]:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
          <div className={LIVE_PANEL + " space-y-2 p-3"}>
            <Bar className="mb-3 h-4 w-24" />
            {times(5, (i) => (
              <div key={i} className="live-card space-y-2.5 rounded-xl border px-3 py-3">
                <Bar className="h-2.5 w-24" />
                <Bar className="h-4 w-4/5" />
                <Bar className="h-4 w-3/5" />
              </div>
            ))}
          </div>
          <PanelSkeleton rows={9} surface={LIVE_PANEL} className="min-h-[420px]" />
        </div>
        <Status page="Live" />
      </ThemedPage>
    </>
  );
}
