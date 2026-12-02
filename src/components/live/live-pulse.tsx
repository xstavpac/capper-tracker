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
import { buildPulse, pulseCardState, pulseCountPills, pulseRecordPills, pulseWaitingLabel, PULSE_CARD, PULSE_NARROW, type PulseCardState } from "@/lib/picks-pulse";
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
const GREY_LINE = "#94A3B8";
const GREY_FILL = "#EFF2F6";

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
// Wide: the card, in every state (loading / live / finished / before the first game / no picks). Narrow: a faint flat
// baseline when there is no line.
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

// From 900px: a self-contained light card over the banner's right side (banner-shared.css .bnr-pcard), rendered from
// first paint in every state with the same frame: header (dot + "Picks Pulse" [+ "Inactive"] on the left, the one link,
// "Full chart", to /picks on the Live view, on the right), the sparkline box, the chips row. No axes, units or ROI.
//   loading  - grey static dot, dashed zero line, three shimmering placeholder pills (no provider yet: /live's skeleton)
//   live     - pulsing red dot, the line in red / green with its tinted area and a hollow end dot, winning / losing / pending
//   finished - greyer border, "Inactive", today's line in grey with a small solid end dot, won / lost / pending
//   before   - "Inactive", dashed zero line with "First game starts <time>" (local time), "N picks waiting"
//   empty    - no picks today: the dashed zero line only
// Everything comes from the provider's existing data (today's rows, the score feed, the snapshot points): nothing fetches here.
function PicksPulseWide() {
  const lp = useLivePortfolio();
  const state: PulseCardState = pulseCardState(lp ? { total: lp.slate.total, inPlay: lp.portfolio.inPlay, visible: lp.visible } : null);
  const shape =
    lp && (state === "live" || state === "finished")
      ? buildPulse({ visible: lp.visible, points: lp.points, now: lp.now, current: lp.portfolio.netUnits, from: lp.chartFrom }, PULSE_CARD)
      : null;
  const { w, h } = PULSE_CARD;
  const idle = state === "finished" || state === "before";
  const grey = state === "finished";
  const color = grey ? GREY_LINE : shape?.tone === "green" ? GREEN : RED;
  const pills =
    !lp || state === "empty"
      ? []
      : state === "live"
        ? pulseCountPills(lp.portfolio.counts)
        : state === "finished"
          ? pulseRecordPills(lp.portfolio.record, lp.portfolio.counts.pending)
          : state === "before"
            ? [{ key: "pending" as const, n: lp.slate.total, label: pulseWaitingLabel(lp.slate.total) }]
            : [];
  const baseY = shape ? shape.baseY : h / 2;
  return (
    <div className={"bnr-pulse bnr-pcard" + (idle ? " is-idle" : "") + (state === "live" && lp?.stale ? " opacity-60" : "")} data-state={state}>
      <div className="bnr-pcard-head">
        <span className="bnr-pcard-title">
          <span className={"bnr-pcard-dot" + (state === "live" ? " pp-live" : state === "loading" ? " is-loading" : " is-grey")} aria-hidden="true" />
          Picks Pulse
          {idle && <span className="bnr-pcard-idle">Inactive</span>}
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
          {shape && <path d={shape.area} fill={grey ? GREY_FILL : color} fillOpacity={grey ? 1 : 0.1} stroke="none" />}
          <path d={`M0 ${baseY} H${w}`} fill="none" stroke="#94a3b8" strokeOpacity=".7" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          {shape && <path d={shape.line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
          {shape?.tail && <path d={shape.tail} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray="1 5" vectorEffect="non-scaling-stroke" />}
        </svg>
        {shape && (
          <span
            className={grey ? "bnr-pcard-end is-solid" : "bnr-pcard-end"}
            style={{ left: (shape.end.x / w) * 100 + "%", top: (shape.end.y / h) * 100 + "%", ...(grey ? { background: color } : { borderColor: color }) }}
            aria-hidden="true"
          />
        )}
        {state === "before" && lp?.slate.firstStartMs != null && <FirstGameNote ms={lp.slate.firstStartMs} />}
      </div>
      <div className="bnr-pcard-counts">
        {state === "loading"
          ? [0, 1, 2].map((i) => <span key={i} className="bnr-pcard-ph" aria-hidden="true" />)
          : pills.map((p) => (
              <span key={p.key} className={PILL + (idle ? PILL_TONE.pending : PILL_TONE[p.key])}>
                {p.label}
              </span>
            ))}
      </div>
    </div>
  );
}

// "First game starts 6:30 PM" in the viewer's local time. The server does not know the viewer's time zone, so the time is
// written only once hydrated (the note sits over the plot, absolutely placed: nothing moves when it appears).
const noopSubscribe = () => () => {};
function FirstGameNote({ ms }: { ms: number }) {
  const client = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!client) return null;
  const time = new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return <span className="bnr-pcard-note">First game starts {time}</span>;
}
