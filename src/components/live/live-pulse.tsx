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
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { LivePortfolioProvider, useLivePortfolio, type FeedScores } from "@/components/picks/live-portfolio";
import { useSharedLiveScores } from "@/components/live/use-live-scores";
import { buildPulse, pulseCountPills, PULSE_H, PULSE_W } from "@/lib/picks-pulse";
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

// The banner overlay (components/dashboard/page-banner.tsx `overlay`): the line and the count row, one link to
// /picks on the Live view. Renders nothing in the empty state, where LiveHeartbeat shows the heartbeat instead.
export function PicksPulse() {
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
