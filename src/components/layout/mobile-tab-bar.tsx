"use client";

import Link from "next/link";
import { useNavHighlight } from "@/components/layout/use-nav-highlight";
import { useParlayPool } from "@/components/parlay/parlay-pool-context";
import { LiveDot, NAV_ITEMS, isActiveHref, type NavItem } from "@/components/layout/nav-items";

// Below md only: the app's primary navigation as a bottom tab bar
// (Dashboard, Cappers, Live, Picks, Parlay). Everything comes from NAV_ITEMS, so
// the hrefs, icons, active logic and Live's dot match the header's tabs. Charts
// has no tab (it is switched off, see src/lib/charts-flag.ts). From md the
// header nav (and the hamburger below 1024px) is unchanged and this renders
// nothing visible.
const TAB_HREFS = ["/dashboard", "/cappers", "/live", "/picks", "/parlay"];

function pick(hrefs: string[]): NavItem[] {
  return hrefs.map((href) => NAV_ITEMS.find((i) => i.href === href)).filter((i): i is NavItem => !!i);
}

// The bar looks the same in light and dark mode: the top header's navy (#0A1530, site-header.tsx)
// with no theme variants. The active tab is a raised blue pill (the selected league chip's gradient).
const TAB_BASE =
  "relative m-1 flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] leading-none transition-all duration-200 ease-out motion-reduce:transition-none ";
const TAB_ACTIVE =
  "-translate-y-0.5 bg-[linear-gradient(180deg,#3b82f6,#1d4ed8)] font-semibold text-white shadow-[0_6px_18px_rgba(37,99,235,.45),inset_0_1px_0_rgba(255,255,255,.35)]";
const TAB_IDLE = "font-medium text-slate-300";

export function MobileTabBar() {
  const { pathname, shownPath, onNavClick } = useNavHighlight();
  const { slipSize } = useParlayPool();
  const tabs = pick(TAB_HREFS);

  return (
    <div className="md:hidden">
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-[#0A1530] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5">
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = isActiveHref(shownPath, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                // Parlay: not prefetched, as the header's Parlay button wasn't, so showing the tab on every
                // page costs no request. The other tabs keep the prefetch they always had.
                prefetch={item.slipBadge ? false : undefined}
                onClick={onNavClick(item.href)}
                aria-label={item.shortLabel ? item.label + (item.slipBadge && slipSize > 0 ? ", " + slipSize + " in parlay slip" : "") : undefined}
                aria-current={isActiveHref(pathname, item.href) ? "page" : undefined}
                className={TAB_BASE + (active ? TAB_ACTIVE : TAB_IDLE)}
              >
                <span className="relative flex">
                  <Icon className="h-[22px] w-[22px]" />
                  {item.liveDot && <LiveDot ringClassName={active ? "border-[#2563eb]" : "border-[#0A1530]"} />}
                  {/* A legs-in-the-slip dot, as the More tab had. */}
                  {item.slipBadge && slipSize > 0 && !active && (
                    <span aria-hidden="true" className="absolute -right-[3px] -top-[3px] h-[9px] w-[9px] rounded-full border-2 border-[#0A1530] bg-brand-500" />
                  )}
                </span>
                {item.shortLabel ?? item.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
