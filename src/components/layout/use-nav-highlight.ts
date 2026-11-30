"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";

// A click the router takes, not one the browser does (a new tab or window).
const plainClick = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

// Which path the header and the tab bar light. usePathname only moves once the router has something
// to show for the new route, which takes a server round trip when the link's prefetch hasn't landed
// yet; the clicked tab is lit from the click until then. For looks only: aria-current stays on the
// page that is really showing.
export function useNavHighlight() {
  const pathname = usePathname();
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => setPending(null), [pathname]);
  return {
    pathname,
    shownPath: pending ?? pathname,
    onNavClick: (href: string) => (e: MouseEvent) => {
      if (plainClick(e)) setPending(href === pathname ? null : href);
    },
  };
}
