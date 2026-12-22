"use client";

// My Parlays' context: what the tags, notice, button and panel read (the provider is my-parlays-provider.tsx). Kept
// free of the slip context and the server actions, so the generator's components that read it still load under
// plain Node in their tests. The default value (no provider) is empty and inert: those components render the same
// without it.
import { createContext, useContext } from "react";
import { computeExposure, type Exposure, type ExposureBet, type LegTags } from "@/lib/parlay/exposure";
import type { Ticket } from "@/lib/parlay/my-parlays";
import { EMPTY_TODAY, type TodayParlays } from "@/lib/parlay/exposure-ui";

// Also the StatusSource ticketState reads (pick statuses by pick id, own-graded legs' statuses by leg id).
export type MyParlaysData = { tickets: Ticket[]; maxNumber: number; pickStatuses: Record<string, string>; ownStatuses: Record<string, string> };

export type MyParlaysValue = {
  enabled: boolean;
  data: MyParlaysData;
  now: Date;
  open: Ticket[];
  exposure: Exposure;
  // Today's parlays (sent this betting day, or still open): what the generator's summary and its bars count.
  today: TodayParlays;
  nextNumber: number;
  tagsFor: (bet: ExposureBet, ownTicketId?: string) => LegTags;
  refresh: () => Promise<void>;
  remove: (ticketId: string) => Promise<boolean>;
  // "Start fresh": every parlay, open and settled.
  clearAll: () => Promise<boolean>;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  // A leg's "↔ Hedged on N" chip: open the panel on that game's Hedges entry (or, with none - a leg not yet sent -
  // on the parlays holding the other side). Cleared when the panel closes.
  hedgeFocus: HedgeFocus | null;
  openHedges: (focus: HedgeFocus) => void;
  summaryFocus: SummaryFocus | null;
  focusSummary: (focus: SummaryFocus | null) => void;
};

export type HedgeFocus = { gameId: string; ticketIds: string[] };

// The pre-send notice's tap: open the Parlay Summary's bars with these legs marked (each with the parlays it would
// be on if the card were sent, of `of`). `at` tells one tap from the next.
export type SummaryFocus = { legs: { key: string; after: number }[]; of: number; at: number };

export const EMPTY_MY_PARLAYS: MyParlaysData = { tickets: [], maxNumber: 0, pickStatuses: {}, ownStatuses: {} };
const NO_TAGS: LegTags = { count: 0, ticketNumbers: [], others: 0, side: null, hedgedOn: 0, hedgeTicketIds: [], partialOn: 0, partialTicketIds: [], oppositionKinds: [], hedgeGameId: null, isNew: false };

export const MyParlaysContext = createContext<MyParlaysValue>({
  enabled: false,
  data: EMPTY_MY_PARLAYS,
  now: new Date(0),
  open: [],
  exposure: computeExposure([]),
  today: EMPTY_TODAY,
  nextNumber: 1,
  tagsFor: () => NO_TAGS,
  refresh: async () => undefined,
  remove: async () => false,
  clearAll: async () => false,
  panelOpen: false,
  setPanelOpen: () => undefined,
  hedgeFocus: null,
  openHedges: () => undefined,
  summaryFocus: null,
  focusSummary: () => undefined,
});

export const useMyParlays = () => useContext(MyParlaysContext);
