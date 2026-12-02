"use client";

// Picks Pulse on the Live tab (components/live/live-banner.tsx): the banner's line, the Momentum card's
// Live series for ALL of the viewer's picks today. The data is /picks' own LivePortfolioProvider
// (components/picks/live-portfolio.tsx): the picks rows the page passes in (cached per user), the server's
// live_snapshots rows plus this tab's points, and the multi-sport score poll.
//
// No double polling: the board's LiveScoresProvider already polls the active sport, so PulseScoresFeed hands
// those scores to the provider (feed) and the provider's own poll skips that sport. With no board mounted
// nothing else polls the sport, and the provider requests it like any other. The page is never refreshed on a
// final here (refreshOnFinal false); snapshot writes follow the same rules as /picks (finals 30 s, timed 5 min,
// enforced by the server's insert, unfiltered view).
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { LivePortfolioProvider, useLivePortfolio, type FeedScores } from "@/components/picks/live-portfolio";
import { useSharedLiveScores } from "@/components/live/use-live-scores";
import { buildPulse, pulseCountPills, PULSE_CARD, PULSE_NARROW } from "@/lib/picks-pulse";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import type { ScoreGame } from "@/server/data/odds";

const FeedSink = createContext<((f: FeedScores) => void) | null>(null);

export function LivePulseProvider({
  rows,
  dayKey,
  serverNowMs,
  activeSport,
  boardMounted,
  initialScores,
  children,
}: {
  rows: LivePortfolioRow[];
  dayKey: string;
  serverNowMs: number;
  activeSport: string;
  // A board (and so its score poll) is mounted for the active sport.
  boardMounted: boolean;
  initialScores: ScoreGame[];
  children: ReactNode;
}) {
  const [reported, setReported] = useState<FeedScores | null>(null);
  const feed = useMemo<FeedScores | null>(() => {
    if (!boardMounted) return null;
    return reported && reported.sportKey === activeSport ? reported : { sportKey: activeSport, games: initialScores };
  }, [boardMounted, reported, activeSport, initialScores]);
  return (
    <FeedSink.Provider value={setReported}>
      <LivePortfolioProvider rows={rows} dayKey={dayKey} unfiltered serverNowMs={serverNowMs} available feed={feed} refreshOnFinal={false}>
        {children}
      </LivePortfolioProvider>
    </FeedSink.Provider>
  );
}

// Mounted inside the board's LiveScoresProvider: passes its scores up, and reads nothing else.
export function PulseScoresFeed({ sportKey }: { sportKey: string }) {
  const games = useSharedLiveScores();
  const report = useContext(FeedSink);
  useEffect(() => {
    report?.({ sportKey, games });
  }, [report, sportKey, games]);
  return null;
}

// The desktop card stays light in dark mode, like the banner it sits on, so the pills have no dark variants.
const PILL = "inline-flex h-[18px] items-center whitespace-nowrap rounded-full px-2 text-[11px] font-semibold leading-none tabular-nums ";
const PILL_TONE = {
  winning: "bg-emerald-50 text-emerald-700",
  losing: "bg-red-50 text-red-700",
  pending: "bg-[#EEF0F4] text-[#5B6275]",
} as const;
const GREEN = "#16a34a";
const RED = "#dc2626";

// The Pulse's line, or null in the empty state. ONE rule for both sides of the switch below: PicksPulse draws
// exactly when this is non-null, and LiveHeartbeat renders exactly when it is null.
function usePulseShape() {
  const lp = useLivePortfolio();
  const shape = lp ? buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits, from: lp.chartFrom }) : null;
  return { lp, shape };
}

// The Live banner's decorative heartbeat (the waveform, components/banners/live.tsx): rendered only while Picks
// Pulse has no line - a conditional render, not CSS hiding, so the two are never both in the DOM. Outside a
// LivePulseProvider (no Pulse at all) it always renders.
export function LiveHeartbeat({ children }: { children: ReactNode }) {
  const { shape } = usePulseShape();
  return shape ? null : <>{children}</>;
}

// Which Pulse draws: the 900px breakpoint the banner itself switches at (banners/banner-shared.css). On the server
// the width is unknown, so both are rendered under classes that hide the other (nothing paints where it should
// not); once hydrated the other one is dropped from the DOM, so only one Pulse is ever mounted. Without matchMedia
// (jsdom) it is the wide one.
const WIDE_QUERY = "(min-width: 900px)";
type PulseWidth = "wide" | "narrow" | "server";
function usePulseWidth(): PulseWidth {
  return useSyncExternalStore<PulseWidth>(
    (onChange) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mq = window.matchMedia(WIDE_QUERY);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => (window.matchMedia && !window.matchMedia(WIDE_QUERY).matches ? "narrow" : "wide"),
    () => "server"
  );
}

// The banner overlay (components/dashboard/page-banner.tsx `overlay`): the line and the count row, one link to
// /picks on the Live view. One LivePulseProvider feeds whichever version shows; neither fetches or polls itself.
// Wide: renders nothing in the empty state (LiveHeartbeat shows the heartbeat instead). Narrow: a faint flat baseline.
export function PicksPulse() {
  const width = usePulseWidth();
  return (
    <>
      {width !== "narrow" && (
        <div className={width === "server" ? "pp-wide-slot hidden min-[900px]:block" : "pp-wide-slot"}>
          <PicksPulseWide />
        </div>
      )}
      {width !== "wide" && (
        <div className={width === "server" ? "pp-narrow-slot min-[900px]:hidden" : "pp-narrow-slot"}>
          <PicksPulseNarrow />
        </div>
      )}
    </>
  );
}

const NARROW_DOT = { winning: "bg-[#16a34a]", losing: "bg-[#dc2626]", pending: "bg-[#94a3b8]" } as const;

// Below 900px: a thin line along the banner's bottom with the spelled-out counts above it, right-aligned. One link,
// 44px tall at least, anchored to the card's bottom edge (banner-shared.css .bnr-pm). Below 700px the Live banner has
// 15px of extra bottom padding ALWAYS (so nothing jumps when the Pulse appears); empty state = a faint flat baseline
// in the same spot, no counts, not a link.
function PicksPulseNarrow() {
  const lp = useLivePortfolio();
  const shape = lp ? buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits, from: lp.chartFrom }, PULSE_NARROW) : null;
  if (!lp || !shape) {
    return (
      <span className="bnr-pm-base" aria-hidden="true">
        <span />
      </span>
    );
  }
  const color = shape.tone === "green" ? GREEN : RED;
  const pills = pulseCountPills(lp.portfolio.counts);
  const { w, h } = PULSE_NARROW;
  return (
    <Link
      href="/picks?momentum=live"
      aria-label="Picks Pulse: open live chart"
      className={"bnr-pm outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 " + (lp.stale ? "opacity-60" : "")}
    >
      {pills.length > 0 && (
        <span className="bnr-pm-counts">
          {pills.map((p) => (
            <span key={p.key} className="bnr-pm-count">
              <span className={"bnr-pm-cdot " + NARROW_DOT[p.key]} aria-hidden="true" />
              {p.label}
            </span>
          ))}
        </span>
      )}
      <span className="bnr-pm-plot">
        <svg className="bnr-pm-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          <path d={shape.line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {shape.tail && <path d={shape.tail} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray="1 5" vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="bnr-pm-end" style={{ left: (shape.end.x / w) * 100 + "%", top: (shape.end.y / h) * 100 + "%", background: color }} aria-hidden="true" />
      </span>
    </Link>
  );
}

// From 900px: a self-contained light card over the banner's right side (banner-shared.css .bnr-pcard). Header: a red dot
// (pulsing while any pick is live) + "Picks Pulse", and the one link, "Full chart", to /picks on the Live view. Then the
// sparkline (no axes or labels: a dashed zero line across the card, the tinted area between the line and zero, a
// hollow end dot) and the count pills. No units or ROI.
function PicksPulseWide() {
  const { lp, shape } = usePulseShape();
  if (!lp || !shape) return null;
  const wide = buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits, from: lp.chartFrom }, PULSE_CARD);
  if (!wide) return null;
  const color = wide.tone === "green" ? GREEN : RED;
  const pills = pulseCountPills(lp.portfolio.counts);
  const c = lp.portfolio.counts;
  const live = c.winning + c.losing + c.tied > 0;
  const { w, h } = PULSE_CARD;
  return (
    <div className={"bnr-pulse bnr-pcard pp-on " + (lp.stale ? "opacity-60" : "")}>
      <div className="bnr-pcard-head">
        <span className="bnr-pcard-title">
          <span className={"bnr-pcard-dot" + (live ? " pp-live" : "")} aria-hidden="true" />
          Picks Pulse
        </span>
        <Link
          href="/picks?momentum=live"
          aria-label="Picks Pulse: open live chart"
          className="bnr-pcard-link rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
        >
          Full chart <span aria-hidden="true">›</span>
        </Link>
      </div>
      <div className="bnr-pcard-plot">
        <svg className="bnr-pcard-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
          <path d={wide.area} fill={color} fillOpacity=".1" stroke="none" />
          <path d={`M0 ${wide.baseY} H${w}`} fill="none" stroke="#94a3b8" strokeOpacity=".7" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          <path d={wide.line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {wide.tail && <path d={wide.tail} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray="1 5" vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="bnr-pcard-end" style={{ left: (wide.end.x / w) * 100 + "%", top: (wide.end.y / h) * 100 + "%", borderColor: color }} aria-hidden="true" />
      </div>
      {pills.length > 0 && (
        <div className="bnr-pcard-counts">
          {pills.map((p) => (
            <span key={p.key} className={PILL + PILL_TONE[p.key]}>
              {p.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
