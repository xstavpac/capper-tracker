"use client";

// The Live tab's live portfolio, for the Picks Pulse chart card (components/live/live-pulse-chart.tsx): the
// shared LivePortfolioProvider (components/picks/live-portfolio.tsx) over ALL of the viewer's picks today -
// the picks rows the page passes in (cached per user), the server's live_snapshots rows plus this tab's
// points, and the multi-sport score poll.
//
// No double polling: the board's LiveScoresProvider already polls the active sport, so PulseScoresFeed hands
// those scores to the provider (feed) and the provider's own poll skips that sport. With no board mounted
// nothing else polls the sport, and the provider requests it like any other. The page is never refreshed on a
// final here (refreshOnFinal false). Nothing here writes snapshots: the live-snapshots cron is the only writer.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { LivePortfolioProvider, type FeedScores } from "@/components/picks/live-portfolio";
import { useSharedLiveScores } from "@/components/live/use-live-scores";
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
      <LivePortfolioProvider rows={rows} dayKey={dayKey} chart serverNowMs={serverNowMs} available feed={feed} refreshOnFinal={false}>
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
