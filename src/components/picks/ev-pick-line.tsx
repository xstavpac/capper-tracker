// A one-line "pick text - odds - units" row text with the +EV badge right after the pick text, at EXACTLY the height
// the same text has without a badge (the game page's non-MLB/NFL pick list).
//
// That list's text wraps freely: on a phone "Columbus Blue Jackets ML - +150 - 1u" takes two lines. A badge that takes
// inline width can push a line the row never had, and a single truncated line drops one it did have. So:
//   - the plain text (`label - tail`), exactly as the row renders without a badge, sits in a grid cell, invisible:
//     it alone sets the cell's width and height, so the row is the height it always was
//   - the visible line sits in the same cell with size containment (it adds nothing to the cell's size), and a
//     container query on the cell's height picks its layout: one line tall -> `label… [badge] - tail` on one line,
//     the pick text truncating; two or more -> `label… [badge]` then the tail on the next line, as the plain text
//     would have wrapped
// The badge itself never wraps (EvBadge).
import type { ReactNode } from "react";
import { EvBadge } from "@/components/picks/ev-badge";
import type { EvBadgeData } from "@/lib/ev-badge";

export function EvPickLine({ label, tail, ev, className }: { label: string; tail: ReactNode; ev: EvBadgeData; className: string }) {
  return (
    <div className={className + " grid"}>
      {/* Sets the size. The same text and spacing as the badge-less row. */}
      <div aria-hidden="true" className="invisible col-start-1 row-start-1">
        {label} {tail}
      </div>
      <div className="col-start-1 row-start-1 min-w-0 [container-type:size]">
        <div className="flex min-w-0 items-center gap-1 [@container(min-height:30px)]:flex-wrap [@container(min-height:30px)]:gap-y-0">
          <span className="flex min-w-0 items-center gap-1 [@container(min-height:30px)]:basis-full">
            <span className="min-w-0 truncate">{label}</span>
            <EvBadge ev={ev} />
          </span>
          <span className="shrink-0 whitespace-nowrap">{tail}</span>
        </div>
      </div>
    </div>
  );
}
