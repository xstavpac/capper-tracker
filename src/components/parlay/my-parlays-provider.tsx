"use client";

// My Parlays on /parlay: the user's saved tickets (loaded by the page, server/data/my-parlays.ts), refreshed after a
// save or a delete - never polled. Works out which tickets are open and how they overlap (lib/parlay/exposure.ts).
//
// Information only: the tags, notice and panel read this; nothing that builds a parlay does.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { MyParlaysContext, type HedgeFocus, type MyParlaysData, type MyParlaysValue, type SummaryFocus } from "@/components/parlay/my-parlays-context";
import { computeExposure, legTags, openTicketsOf, type ExposureBet } from "@/lib/parlay/exposure";
import { todayParlays } from "@/lib/parlay/exposure-ui";
import { clearMyParlaysAction, deleteSentParlayAction, getMyParlaysAction } from "@/server/actions/my-parlays";

// Open / Settled turns on the clock (every leg's game 6 h past), so the clock moves on its own - no fetch.
const CLOCK_MS = 5 * 60_000;

export function MyParlaysProvider({ initial, children }: { initial: MyParlaysData; children: ReactNode }) {
  const [data, setData] = useState<MyParlaysData>(initial);
  const [now, setNow] = useState(() => new Date());
  const [panelOpen, setPanelOpenState] = useState(false);
  const [hedgeFocus, setHedgeFocus] = useState<HedgeFocus | null>(null);
  const [summaryFocus, focusSummary] = useState<SummaryFocus | null>(null);
  const setPanelOpen = useCallback((o: boolean) => {
    setPanelOpenState(o);
    if (!o) setHedgeFocus(null);
  }, []);
  const openHedges = useCallback((focus: HedgeFocus) => {
    setHedgeFocus(focus);
    setPanelOpenState(true);
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(t);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setData(await getMyParlaysAction());
      setNow(new Date());
    } catch {
      // Keeps what it has; the next save or page load reads again.
    }
  }, []);

  const remove = useCallback(
    async (ticketId: string) => {
      // Gone from the view at once; put back if the delete didn't land.
      const before = data;
      setData((d) => ({ ...d, tickets: d.tickets.filter((t) => t.id !== ticketId) }));
      const r = await deleteSentParlayAction(ticketId).catch(() => ({ ok: false }));
      if (!r.ok) setData(before);
      else void refresh();
      return r.ok;
    },
    [data, refresh]
  );

  // "Start fresh": the view empties at once (the next parlay is #1); put back if the delete didn't land.
  const clearAll = useCallback(async () => {
    const before = data;
    setData((d) => ({ ...d, tickets: [], maxNumber: 0 }));
    const r = await clearMyParlaysAction().catch(() => ({ ok: false, deleted: 0 }));
    if (!r.ok) setData(before);
    else void refresh();
    return r.ok;
  }, [data, refresh]);

  const open = useMemo(() => openTicketsOf(data.tickets, data, now), [data, now]);
  const exposure = useMemo(() => computeExposure(open), [open]);
  const today = useMemo(() => todayParlays(data.tickets, open, now), [data.tickets, open, now]);
  const tagsFor = useCallback((bet: ExposureBet, ownTicketId?: string) => legTags(exposure, bet, ownTicketId), [exposure]);

  const value = useMemo<MyParlaysValue>(
    () => ({ enabled: true, data, now, open, exposure, today, nextNumber: data.maxNumber + 1, tagsFor, refresh, remove, clearAll, panelOpen, setPanelOpen, hedgeFocus, openHedges, summaryFocus, focusSummary }),
    [data, now, open, exposure, today, tagsFor, refresh, remove, clearAll, panelOpen, setPanelOpen, hedgeFocus, openHedges, summaryFocus]
  );
  return <MyParlaysContext.Provider value={value}>{children}</MyParlaysContext.Provider>;
}
