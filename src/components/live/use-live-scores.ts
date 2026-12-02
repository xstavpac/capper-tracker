"use client";

import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ScoreGame } from "@/server/data/odds";
import { useSafePoll } from "@/lib/use-safe-poll";

// Extracted from live-scoreboard.tsx as a pure refactor so Grid Live can poll
// the exact same scores feed instead of running a second interval. Polls
// through useSafePoll (src/lib/use-safe-poll.ts), the app's sanctioned polling
// hook: no fetches while the tab is hidden, an immediate refresh when it
// becomes visible again, backed-off retries on failure, and a stop after
// repeated failures (the hand-rolled setInterval it replaced did none of
// these, so a background tab polled all day).
//
// The interval itself balances "genuinely live" against Vercel function
// invocations - a game state (score, inning) realistically changes at most
// every few minutes, so polling faster than this would just be extra cost
// for no visible benefit.
export const LIVE_POLL_INTERVAL_MS = 25000;

// The fetch useSafePoll runs each tick: throws on a non-2xx or a malformed body
// so the hook counts it as a failure (and backs off) rather than treating it as
// a successful empty poll.
export async function fetchLiveScores(activeSport: string, signal: AbortSignal): Promise<ScoreGame[]> {
  const res = await fetch(`/api/live/scores?sport=${encodeURIComponent(activeSport)}`, { cache: "no-store", signal });
  if (!res.ok) throw new Error("live scores " + res.status);
  const data = await res.json();
  if (!Array.isArray(data.scores)) throw new Error("live scores: no scores array");
  return data.scores;
}

// Several sports in one request (?sports=), keyed by sport key. A sport whose
// read failed on the server has no key. Same failure rules as fetchLiveScores.
export async function fetchMultiSportLiveScores(sportKeys: string[], signal: AbortSignal): Promise<Record<string, ScoreGame[]>> {
  const res = await fetch(`/api/live/scores?sports=${sportKeys.map(encodeURIComponent).join(",")}`, { cache: "no-store", signal });
  if (!res.ok) throw new Error("live scores " + res.status);
  const data = await res.json();
  const bySport = data.scoresBySport;
  if (!bySport || typeof bySport !== "object" || Array.isArray(bySport) || !Object.values(bySport).every(Array.isArray)) {
    throw new Error("live scores: no scoresBySport object");
  }
  return bySport as Record<string, ScoreGame[]>;
}

// The board polls only while there is something to watch: a game in progress, or one starting within
// BOARD_PREGAME_MS (a preview game up to DELAYED_START_GRACE_MS past its start time counts too - a delayed
// start). Otherwise the poll is off (it used to run every 25 s all night) and one timer wakes the board
// BOARD_PREGAME_MS before the next start. While idle, focusing the tab or showing it again takes one fresh read
// (at most once a minute), so a game that went live in the meantime turns the poll back on. A hidden tab never
// polls either way (useSafePoll). Final, postponed and cancelled games never keep it on.
export const BOARD_PREGAME_MS = 30 * 60 * 1000;
export const DELAYED_START_GRACE_MS = 4 * 60 * 60 * 1000;
const IDLE_REFRESH_MIN_GAP_MS = 60 * 1000;
const MAX_WAKE_MS = 30 * 60 * 1000;

export type BoardPollPlan = { active: boolean; wakeAt: number | null };

export function boardPollPlan(games: Pick<ScoreGame, "status" | "commenceTime">[], now: number): BoardPollPlan {
  let active = false;
  let next: number | null = null;
  for (const g of games) {
    if (g.status === "live") {
      active = true;
      continue;
    }
    if (g.status !== "preview") continue;
    const t = Date.parse(g.commenceTime);
    if (!Number.isFinite(t)) continue;
    if (t - BOARD_PREGAME_MS <= now) {
      if (now - t <= DELAYED_START_GRACE_MS) active = true;
      continue;
    }
    if (next === null || t < next) next = t;
  }
  return { active, wakeAt: active || next === null ? null : next - BOARD_PREGAME_MS };
}

export function useLiveScores(activeSport: string, initialScores: ScoreGame[]): ScoreGame[] {
  const [scores, setScores] = useState(initialScores);
  const [now, setNow] = useState(() => Date.now());

  // Resets on navigation (sport tab switch, filters) via the key prop the
  // caller is mounted with - this just keeps score state in sync with a
  // fresh server-rendered initial snapshot on that same reset, so switching
  // sports doesn't show the previous tab's scores for a moment before the
  // first poll lands.
  useEffect(() => {
    setScores(initialScores);
    setNow(Date.now());
  }, [initialScores]);

  const plan = useMemo(() => boardPollPlan(scores, now), [scores, now]);

  const { data: polled } = useSafePoll<ScoreGame[]>({
    fetcher: (signal) => fetchLiveScores(activeSport, signal),
    enabled: plan.active,
    intervalMs: LIVE_POLL_INTERVAL_MS,
  });
  useEffect(() => {
    if (!polled) return;
    setScores(polled);
    setNow(Date.now());
  }, [polled]);

  // Idle: wake BOARD_PREGAME_MS before the next start, re-checked at least every 30 minutes (each wake sets
  // `now`, which re-arms this timer even when the wake time itself has not moved).
  useEffect(() => {
    if (plan.active || plan.wakeAt === null) return;
    const wait = Math.min(Math.max(plan.wakeAt - Date.now(), 1_000), MAX_WAKE_MS);
    const id = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(id);
  }, [plan.active, plan.wakeAt, now]);

  // Idle: one fresh read when the tab is focused or shown again (throttled).
  const lastIdleRefresh = useRef(0);
  useEffect(() => {
    if (plan.active) return;
    let ctrl: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      const t = Date.now();
      if (t - lastIdleRefresh.current < IDLE_REFRESH_MIN_GAP_MS) return;
      lastIdleRefresh.current = t;
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      fetchLiveScores(activeSport, mine.signal).then(
        (fresh) => {
          if (mine.signal.aborted) return;
          setScores(fresh);
          setNow(Date.now());
        },
        () => {}
      );
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      ctrl?.abort();
    };
  }, [plan.active, activeSport]);

  return scores;
}

// One poll for the whole /live page. live/page.tsx mounts this once around the
// category panel and the board, so the panel's slate counts and the board's
// cards read the same scores on the same tick instead of each running its own
// interval.
const LiveScoresContext = createContext<ScoreGame[] | null>(null);

export function LiveScoresProvider({
  activeSport,
  initialScores,
  children,
}: {
  activeSport: string;
  initialScores: ScoreGame[];
  children: ReactNode;
}) {
  const scores = useLiveScores(activeSport, initialScores);
  return createElement(LiveScoresContext.Provider, { value: scores }, children);
}

export function useSharedLiveScores(): ScoreGame[] {
  const scores = useContext(LiveScoresContext);
  if (scores === null) throw new Error("useSharedLiveScores must be used inside LiveScoresProvider");
  return scores;
}

// For the category panel, which also renders when no board (and so no
// provider, and no poll) is mounted: null means "no board on the page".
export function useSharedLiveScoresIfAny(): ScoreGame[] | null {
  return useContext(LiveScoresContext);
}
