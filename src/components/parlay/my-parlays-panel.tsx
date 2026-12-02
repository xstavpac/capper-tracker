"use client";

// My Parlays: the header button on /parlay ("My Parlays (N)", with "Heavy on <leg>" when one leg is on more than
// half of the open tickets), and the panel it opens - a full-screen sheet on phones, a drawer on the right on wider
// screens. Information only.
import { useEffect, useRef } from "react";
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { ExposureTags } from "@/components/parlay/exposure-tags";
import { BANNER_PILL } from "@/components/dashboard/page-banner";
import { ticketLegBet } from "@/lib/parlay/exposure";
import { heavyOn, LEG_STATUS_TEXT, ticketPriceText, ticketStateText } from "@/lib/parlay/exposure-ui";
import { ticketState, type LegStatus, type Ticket } from "@/lib/parlay/my-parlays";

export function MyParlaysButton() {
  const my = useMyParlays();
  if (!my.enabled) return null;
  const n = my.exposure.openTickets;
  const heavy = heavyOn(my.exposure);
  return (
    <button
      type="button"
      data-my-parlays-button
      onClick={() => my.setPanelOpen(true)}
      aria-haspopup="dialog"
      className={BANNER_PILL + " min-h-[44px] cursor-pointer hover:opacity-90 sm:min-h-[30px]"}
      title={heavy ? `Heavy on ${heavy}: it is on more than half of your open tickets` : undefined}
    >
      My Parlays ({n})
      {heavy && (
        <span data-heavy-on className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 flex-none rounded-full bg-orange-500" />
          <span className="max-w-[12rem] truncate">Heavy on {heavy}</span>
        </span>
      )}
    </button>
  );
}

const STATUS_TONE: Record<LegStatus, string> = {
  WIN: "text-[#15803D] dark:text-[#4ADE80]",
  LOSS: "text-red-600 dark:text-red-400",
  PUSH: "text-muted-foreground",
  CANCELLED: "text-muted-foreground",
  PENDING: "text-muted-foreground",
  NOT_GRADED: "text-muted-foreground",
};

const sentText = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function TicketCard({ ticket }: { ticket: Ticket }) {
  const my = useMyParlays();
  const state = ticketState(ticket, { pickStatuses: my.data.pickStatuses }, my.now);
  const price = ticketPriceText(ticket.legs);
  const isOpen = !state.settled;
  return (
    <article
      data-ticket={ticket.number}
      className={
        "rounded-[14px] border border-[#E6E8EF] bg-white px-3.5 py-3 dark:border-border dark:bg-card"
      }
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold text-foreground">
            Ticket #{ticket.number}
            <span className="ml-2 text-xs font-semibold text-muted-foreground">{ticketStateText(state)}</span>
          </p>
          <p className="text-xs font-medium text-muted-foreground">
            {sentText(ticket.sentAt)} · {ticket.legs.length} leg{ticket.legs.length === 1 ? "" : "s"}
            {price && <> · est. <span className="tabular-nums">{price}</span></>}
            {ticket.mode === "HYBRID" && " · Hybrid"}
          </p>
        </div>
        <button
          type="button"
          data-delete-ticket={ticket.number}
          onClick={() => void my.remove(ticket.id)}
          aria-label={`Delete ticket #${ticket.number}: didn't place it`}
          title="Didn't place it"
          className="flex h-11 shrink-0 items-center gap-1 rounded-full px-3 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <span aria-hidden="true" className="text-base leading-none">×</span>
          Didn&apos;t place it
        </button>
      </div>
      <ul className="mt-2 divide-y divide-[#0F1420]/[0.06] dark:divide-white/10">
        {ticket.legs.map((l, i) => {
          const status = state.legStatuses[i];
          const bet = ticketLegBet(l);
          return (
            <li key={l.id} data-ticket-leg className="py-2">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-sm font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
                  {l.betDetail ?? l.betType}
                  <span className="ml-2 text-[11.5px] font-medium text-muted-foreground">
                    {l.awayTeam} @ {l.homeTeam}
                  </span>
                </p>
                <p className="shrink-0 text-xs font-semibold tabular-nums text-foreground">{l.odds > 0 ? "+" + l.odds : l.odds}</p>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span data-leg-status={status} className={"text-[11.5px] font-semibold " + STATUS_TONE[status]}>
                  {LEG_STATUS_TEXT[status]}
                </span>
                {isOpen && <ExposureTags bet={bet} ownTicketId={ticket.id} />}
              </div>
            </li>
          );
        })}
      </ul>
    </article>
  );
}

export function MyParlaysPanel() {
  const my = useMyParlays();
  const dialogRef = useRef<HTMLDivElement>(null);
  const open = my.panelOpen;
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && my.setPanelOpen(false);
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per open
  }, [open]);
  if (!my.enabled || !open) return null;
  const openIds = new Set(my.open.map((t) => t.id));
  const openTickets = my.data.tickets.filter((t) => openIds.has(t.id));
  return (
    <div
      data-my-parlays-backdrop
      className="fixed inset-0 z-50 flex justify-end bg-[#0F1420]/55"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) my.setPanelOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-parlays-title"
        data-my-parlays-panel
        className="flex h-full w-full flex-col overflow-hidden bg-[#F6F7FA] pb-[env(safe-area-inset-bottom)] shadow-[0_24px_60px_rgba(3,11,41,0.35)] outline-none dark:bg-background sm:max-w-[560px]"
      >
        <div className="flex items-center gap-3 border-b border-[#0F1420]/[0.07] bg-white px-4 py-2 dark:border-white/10 dark:bg-card">
          <h2 id="my-parlays-title" className="flex-1 text-[17px] font-bold text-foreground">
            My Parlays
          </h2>
          <button type="button" onClick={() => my.setPanelOpen(false)} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-full text-2xl leading-none text-muted-foreground transition hover:bg-muted hover:text-foreground">
            ×
          </button>
        </div>
        <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3.5">
          {openTickets.length === 0 ? (
            <p className="text-sm font-medium text-muted-foreground">No open tickets. A parlay you open on FanDuel from the generator is saved here.</p>
          ) : (
            openTickets.map((t) => <TicketCard key={t.id} ticket={t} />)
          )}
        </div>
      </div>
    </div>
  );
}
