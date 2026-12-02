"use client";

// The /parlay banner button: "My Parlays (N)" with an orange dot and "Heavy on <leg>" when one leg is on more than half
// of the open tickets. Opens the panel (my-parlays-panel.tsx).
import { useMyParlays } from "@/components/parlay/my-parlays-context";
import { BANNER_PILL } from "@/components/dashboard/page-banner";
import { heavyOn } from "@/lib/parlay/exposure-ui";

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
