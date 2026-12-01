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
import { buildPulse, pulseCountPills, PULSE_H, PULSE_NARROW, PULSE_W } from "@/lib/picks-pulse";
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

const PILL = "inline-flex h-[1.7cqw] items-center whitespace-nowrap rounded-full px-[.9cqw] text-[max(8px,.9cqw)] font-semibold leading-none tabular-nums ";
const PILL_TONE = {
  winning: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
  losing: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400",
  pending: "bg-[#EEF0F4] text-[#5B6275] dark:bg-muted dark:text-muted-foreground",
} as const;
const GREEN = "#16a34a";
const RED = "#dc2626";

// The Pulse's line, or null in the empty state. ONE rule for both sides of the switch below: PicksPulse draws
// exactly when this is non-null, and LiveHeartbeat renders exactly when it is null.
function usePulseShape() {
  const lp = useLivePortfolio();
  const shape = lp ? buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits }) : null;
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
  const shape = lp ? buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits }, PULSE_NARROW) : null;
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

function PicksPulseWide() {
  const { lp, shape } = usePulseShape();
  if (!lp || !shape) return null;
  const color = shape.tone === "green" ? GREEN : RED;
  const pills = pulseCountPills(lp.portfolio.counts);
  return (
    <Link
      href="/picks?momentum=live"
      aria-label="Picks Pulse: open live chart"
      className={"bnr-pulse pp-on rounded-[1.2cqw] outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 " + (lp.stale ? "opacity-60" : "")}
    >
      <svg className="bnr-pulse-svg" viewBox={`0 0 ${PULSE_W} ${PULSE_H}`} aria-hidden="true">
        {shape.zeroY !== null && <path d={`M5 ${shape.zeroY} H${PULSE_W - 5}`} stroke="#93c5fd" strokeOpacity=".45" strokeWidth=".5" strokeDasharray="2 3" fill="none" />}
        {/* soft glow under the line, like the banner's highlight */}
        <path d={shape.line} fill="none" stroke={color} strokeOpacity=".16" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        <path d={shape.line} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        {shape.tail && <path d={shape.tail} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeDasharray="1 5" />}
        <circle className="pp-dot-halo" cx={shape.end.x} cy={shape.end.y} r="5" fill={color} opacity=".3" />
        <circle cx={shape.end.x} cy={shape.end.y} r="2.8" fill={color} stroke="#fff" strokeWidth="1.2" />
      </svg>
      {pills.length > 0 && (
        <span className="bnr-pulse-counts">
          {pills.map((p) => (
            <span key={p.key} className={PILL + PILL_TONE[p.key]}>
              {p.label}
            </span>
          ))}
        </span>
      )}
    </Link>
  );
}
