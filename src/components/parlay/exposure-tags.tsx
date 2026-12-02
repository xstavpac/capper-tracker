"use client";

// My Parlays' tags on one leg (a generated leg, a Swap candidate, a Hybrid leg, a ticket's own leg): ×N open tickets,
// ↔ the other side on ticket #n (a middle named when there is one), Stacked, New. Information only.
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import type { ExposureBet } from "@/lib/parlay/exposure";
import { heavyIfSent, saveFooterText, tagViews, type TagTone } from "@/lib/parlay/exposure-ui";

export const TAG_TONE: Record<TagTone, string> = {
  grey: "bg-[#0F1420]/[0.06] text-[#4B5262] dark:bg-white/10 dark:text-white/75",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  orange: "bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300",
  blue: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  purple: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  green: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
};

const TAG = "inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 [overflow-wrap:anywhere]";

export function ExposureTags({ bet, ownTicketId, className = "" }: { bet: ExposureBet | null; ownTicketId?: string; className?: string }) {
  const my = useMyParlays();
  if (!my.enabled || !bet) return null;
  const views = tagViews(my.tagsFor(bet, ownTicketId), my.exposure.openTickets);
  if (views.length === 0) return null;
  return (
    <span data-exposure-tags className={"flex flex-wrap gap-1 " + className}>
      {views.map((v, i) => (
        <span key={v.kind + i} data-exposure-tag={v.kind} title={v.title} className={TAG + " " + TAG_TONE[v.tone]}>
          {v.text}
        </span>
      ))}
    </span>
  );
}

// Over a parlay about to be sent: only when it would put a leg on more than half the open tickets.
export function HeavyIfSentNotice({ legs, className = "" }: { legs: { bet: ExposureBet; label: string }[]; className?: string }) {
  const my = useMyParlays();
  if (!my.enabled) return null;
  const text = heavyIfSent(my.exposure, legs);
  if (!text) return null;
  return (
    <p role="status" data-heavy-if-sent className={className + " rounded-[12px] border border-orange-200 bg-orange-50 px-3.5 py-2 text-[13px] font-semibold text-orange-800 dark:border-orange-500/30 dark:bg-orange-500/10 dark:text-orange-300"}>
      {text}
    </p>
  );
}

// Under Send to FanDuel.
export function SaveFooter() {
  const my = useMyParlays();
  if (!my.enabled) return null;
  return <p data-save-footer className="mt-2 text-xs font-medium text-muted-foreground">{saveFooterText(my.nextNumber)}</p>;
}
