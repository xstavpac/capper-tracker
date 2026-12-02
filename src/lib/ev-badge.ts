// The +EV badge's view model (components/picks/ev-badge.tsx). Pure and client-safe.
//
// Only three states show a badge: positive (import or a later first +EV), confirmed (still +EV at a recheck) and
// flipped (+EV earlier, not any more). negative / unavailable / no EV at all (props, periods, parlays...) -> null, and
// evBadgeData returns null for them too, so nothing about them crosses to the browser.

// The EV columns a page selects to draw the badge. Spread into an existing pick select - never a query of its own.
export const EV_BADGE_SELECT = {
  evStatus: true,
  evImportPct: true,
  evCurrentPct: true,
  evFairProb: true,
  evSource: true,
  evCheckedAt: true,
  evSharpLine: true,
  evSharpOdds: true,
} as const;

export type EvBadgeColumns = {
  evStatus: string | null;
  evImportPct: number | null;
  evCurrentPct: number | null;
  evFairProb: number | null;
  evSource: string | null;
  evCheckedAt: Date | string | number | null; // number: epoch ms (the capper page's json column)
  evSharpLine: number | null;
  evSharpOdds: number | null;
};

// What crosses to the browser: JSON-safe, and only for the three badge states.
export type EvBadgeData = {
  status: "positive" | "confirmed" | "flipped";
  importPct: number | null;
  currentPct: number | null;
  fairProb: number | null;
  source: "pinnacle" | "consensus" | "pinnacle_alt" | null;
  checkedAt: string | null; // ISO
  sharpLine: number | null;
  sharpOdds: number | null;
  betType: string;
  line: number | null;
};

const BADGE_STATES = new Set(["positive", "confirmed", "flipped"]);

export function evBadgeData(p: Partial<EvBadgeColumns> & { betType: string; line?: number | null }): EvBadgeData | null {
  if (!p.evStatus || !BADGE_STATES.has(p.evStatus)) return null;
  const checked = p.evCheckedAt ?? null;
  return {
    status: p.evStatus as EvBadgeData["status"],
    importPct: p.evImportPct ?? null,
    currentPct: p.evCurrentPct ?? null,
    fairProb: p.evFairProb ?? null,
    source: p.evSource === "pinnacle" || p.evSource === "consensus" || p.evSource === "pinnacle_alt" ? p.evSource : null,
    checkedAt: checked === null ? null : typeof checked === "string" ? checked : new Date(checked).toISOString(),
    sharpLine: p.evSharpLine ?? null,
    sharpOdds: p.evSharpOdds ?? null,
    betType: p.betType,
    line: p.line ?? null,
  };
}

// "+4.0%" / "−1.2%" (a real minus sign).
export function formatEvPct(pct: number): string {
  const r = Math.round(pct * 10) / 10;
  if (r === 0) return "0.0%";
  return (r > 0 ? "+" : "−") + Math.abs(r).toFixed(1) + "%";
}

const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n);
const fmtOdds = (n: number) => (n > 0 ? "+" + n : "−" + Math.abs(n));

export type EvBadgeView = {
  status: EvBadgeData["status"];
  // The number shown; "+4.0%".
  text: string;
  // flipped: the import number, struck through ("+4.0%"). null otherwise, or when there was none.
  struck: string | null;
  // The tooltip, one line each. checkedAt is left to the component (local time).
  fairText: string | null;
  sourceText: string | null;
  movedText: string | null;
  // Full sentence for screen readers / the button label.
  ariaLabel: string;
};

export function evBadgeView(d: EvBadgeData | null | undefined): EvBadgeView | null {
  if (!d) return null;
  const pct = d.status === "positive" ? d.currentPct ?? d.importPct : d.currentPct;
  if (pct === null || !Number.isFinite(pct)) return null;
  const text = formatEvPct(pct);
  const struck = d.status === "flipped" && d.importPct !== null && Number.isFinite(d.importPct) ? formatEvPct(d.importPct) : null;
  const fairText = d.fairProb !== null ? "Fair probability " + (d.fairProb * 100).toFixed(1) + "%" : null;
  const sourceText =
    d.source === "pinnacle"
      ? "Source: Pinnacle (no-vig)"
      : d.source === "pinnacle_alt"
        ? "Source: Pinnacle alternate line (no-vig)"
        : d.source === "consensus"
          ? "Source: consensus of 3+ books"
          : null;
  let movedText: string | null = null;
  if (d.status === "flipped") {
    const lineMoved = d.sharpLine !== null && d.line !== null && d.sharpLine !== d.line;
    const linePart = d.betType === "SPREAD" && d.sharpLine !== null ? signed(d.sharpLine) : d.betType === "TOTAL" && d.sharpLine !== null ? String(d.sharpLine) : null;
    if (lineMoved && linePart) movedText = "Line moved to " + linePart + (d.sharpOdds !== null ? " (" + fmtOdds(d.sharpOdds) + ")" : "");
    else if (d.sharpOdds !== null) movedText = "Pinnacle now " + (linePart ? linePart + " " : "") + fmtOdds(d.sharpOdds);
  }
  const stateWord = d.status === "confirmed" ? "confirmed" : d.status === "flipped" ? "no longer" : "";
  const ariaLabel =
    d.status === "flipped"
      ? "No longer plus EV: " + (struck ? "was " + struck + ", " : "") + "now " + text + " expected value"
      : text + " expected value" + (stateWord ? ", " + stateWord : "");
  return { status: d.status, text, struck, fairText, sourceText, movedText, ariaLabel };
}
