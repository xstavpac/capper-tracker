import { PageBanner } from "@/components/dashboard/page-banner";
import { ParlaySlipPill } from "@/components/parlay/parlay-slip-pill";
import { MyParlaysButton } from "@/components/parlay/my-parlays-button";

// The /parlay banner: the title and motto, with the Parlay slip pill ("3 picks · 2 games") and the My Parlays
// button under them.
export function ParlayBanner() {
  return (
    <PageBanner variant="parlay" title="Parlay Generator" motto="BUILD · HEDGE · FADE">
      <div className="flex flex-wrap items-center gap-2">
        <ParlaySlipPill />
        <MyParlaysButton />
      </div>
    </PageBanner>
  );
}
