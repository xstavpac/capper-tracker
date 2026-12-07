// Old /picks URLs that now live elsewhere. Pure, so the rule is tested without a request.
//
// /picks?momentum=live opened the Momentum card on its Live view (the Live banner's Picks Pulse linked
// there). The live chart is now the Live tab's Picks Pulse card, so any such URL goes to /live.
export function picksRedirectTarget(searchParams: { momentum?: string | string[] }): string | null {
  const m = searchParams.momentum;
  return m === "live" || (Array.isArray(m) && m.includes("live")) ? "/live" : null;
}
