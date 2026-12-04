// The thin win % bar of the record-by-category tiles (category-card.tsx), in a file of its own so client
// components (the team profile modal) can use it without pulling in server/data/stats.ts.
// Green at 50% and up, red below - getRecordColor's rule - and empty while nothing is decided.
// `className` is its place in the card and its track's color.
export function WinPctBar({ winPct, decided, className }: { winPct: number; decided: boolean; className: string }) {
  return (
    <div aria-hidden className={"h-1 shrink-0 overflow-hidden rounded-md " + className}>
      {decided && <div className={"h-full rounded-md " + (winPct >= 50 ? "bg-[#22C55E]" : "bg-[#EF4444]")} style={{ width: Math.min(100, Math.max(0, winPct)) + "%" }} />}
    </div>
  );
}
export const WIN_PCT_TRACK = "bg-[#E3E8F5] dark:bg-white/10";
