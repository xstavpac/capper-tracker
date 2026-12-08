"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { LightningIcon } from "@/components/dashboard/drop-catalog-button";
import { useParlayPool } from "@/components/parlay/parlay-pool-context";
import { HeaderMenu, type HeaderUser } from "@/components/layout/header-menu";
import { SHELL_CONTAINER } from "@/components/layout/shell";
import { useNavHighlight } from "@/components/layout/use-nav-highlight";
import { LiveDot, NAV_ITEMS, ParlayIcon, SlipBadge, isActiveHref } from "@/components/layout/nav-items";

// Today's date under the greeting, e.g. "Monday, Nov 23", in the viewer's own timezone. Set after
// mount: the server's timezone is not the user's, and rendering it there would mismatch on hydration.
// A non-breaking space holds the line's height until then.
function formatLocalDate(now: Date): string {
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  const monthDay = now.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return weekday + ", " + monthDay;
}

function LocalDate() {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    setLabel(formatLocalDate(new Date()));
  }, []);
  return <span className="whitespace-nowrap text-[12px] font-medium leading-[1.2] text-[#a9b8d6]">{label ?? "\u00a0"}</span>;
}

// The logo's mark (the "B" and chevron) cropped from the full lockup in
// /logo-mark.png (1690x470, mark at x 22-480), on a white tile so its navy and
// blue keep their real colors on the navy bar. The tile is 32px (36px, 10px radius, below 768px).
function LogoMark() {
  return (
    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white max-md:h-9 max-md:w-9 max-md:rounded-[10px]">
      <span className="block h-[21px] w-[22px] overflow-hidden">
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed local asset, not worth next/image's overhead at this size */}
        <img src="/logo-mark.png" alt="" className="h-[21px] w-auto max-w-none" />
      </span>
    </span>
  );
}

function MenuIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-5 w-5" aria-hidden="true">
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

// Tab sizes by width (the tabs are hidden below 1024px): 40px tall, 15px/600, 14px side padding, 16px icons,
// 10px radius, 4px between tabs. 1024-1279px steps down to 14px text and 10px side padding so the header
// stays one row from 1024px.
const TAB =
  "relative flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-[10px] px-3.5 text-[15px] font-semibold transition lg:max-xl:gap-1.5 lg:max-xl:px-2.5 lg:max-xl:text-[14px] ";
const TAB_ICON = "h-4 w-4";
const NAV_GAP = "gap-1 xl:gap-[22px]";
const TAB_IDLE = "text-[#C9D3E6] hover:bg-white/5 hover:text-white";
const TAB_ACTIVE = "bg-[#2563EB] text-white";

// The header's purple buttons. Below 768px: 56x46, icon over a 10px label.
const HEADER_ACTION =
  "relative flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] bg-[#7C3AED] px-3 text-[15px] font-bold text-white transition animate-glow-pulse-compact hover:bg-[#6D28D9] motion-reduce:animate-none max-md:h-[46px] max-md:w-14 max-md:flex-col max-md:gap-[3px] max-md:px-0";
const HEADER_ACTION_LABEL = "whitespace-nowrap max-md:text-[10px] max-md:font-semibold max-md:leading-none";

// The app's top bar: logo, the nav tabs (from 1024px), Drop Catalog and the
// hamburger menu. Navy in both themes. Takes only what the (app) layout
// already loads - no data of its own.
export function SiteHeader({
  user,
  showAdminOps = false,
  reviewCount = 0,
  adminAlertCount = 0,
}: {
  user: HeaderUser;
  showAdminOps?: boolean;
  // Leagues in Feed health's ⚠ Check feed; a count badge on the menu's Admin item (admins only).
  adminAlertCount?: number;
  // Pending Telegram-ingest review items; a badge on Drop Catalog (the link to the Catalog Import page).
  reviewCount?: number;
}) {
  const { pathname, shownPath, onNavClick } = useNavHighlight();
  const { slipSize } = useParlayPool();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const triggerWrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on a route change.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Close on a click outside the menu and its button, or on Esc (focus back to the button).
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerWrapRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      // The hamburger (md+) or the avatar (below md), whichever is showing.
      (buttonRef.current?.offsetParent ? buttonRef.current : avatarRef.current)?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <header className="relative z-40 bg-[#0A1530]">
    <div className={SHELL_CONTAINER + " relative flex flex-wrap items-center gap-x-6 gap-y-3 py-3 max-md:flex-nowrap max-md:gap-x-2 max-md:pb-3.5 max-md:pt-2.5 max-md:!pl-[max(12px,env(safe-area-inset-left))] max-md:!pr-[max(12px,env(safe-area-inset-right))] max-[379px]:gap-x-1.5 max-[379px]:!pl-[max(10px,env(safe-area-inset-left))] max-[379px]:!pr-[max(10px,env(safe-area-inset-right))] lg:flex-nowrap"}>
      <Link href="/dashboard" onClick={onNavClick("/dashboard")} aria-label="BettingView" className="flex min-w-0 items-center gap-2.5 rounded-xl max-md:gap-2 max-lg:flex-1 max-[379px]:gap-1.5 sm:shrink-0">
        <LogoMark />
        {/* Below 1024px: the greeting on one line and today's date under it, in the room left beside the purple
            buttons and the avatar (all shrink-0). Below 768px the greeting is 16px/800; below 380px it is 15px and
            the header's gaps and side padding tighten, so both buttons fit. Only below 350px, narrower than any phone
            we lay out for, does it truncate with an ellipsis instead of running into a button. From 1024px: the
            original wordmark, hidden at 1024-1279px where the tabs need the room. */}
        <span className="flex min-w-0 flex-1 flex-col gap-px lg:hidden">
          <span className="whitespace-nowrap text-[18px] font-bold leading-[1.2] text-white max-md:text-[16px] max-md:font-extrabold max-[379px]:text-[15px] max-[349px]:overflow-hidden max-[349px]:text-ellipsis">Welcome back!</span>
          <LocalDate />
        </span>
        <span className="hidden whitespace-nowrap text-[18px] font-bold text-white xl:inline">BettingView</span>
      </Link>

      {/* From 1024px, in the header's single row (see TAB for the sizes per width). The nav fills the space between the logo and the right-hand buttons and centers the tab group in it.
          The header's 24px gap plus ml-4 / mr-2 keeps at least 40px after the logo and 32px before Drop Catalog. */}
      <nav aria-label="Main" className={"hidden items-center lg:ml-4 lg:mr-2 lg:flex lg:flex-1 lg:justify-center " + NAV_GAP}>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isActiveHref(shownPath, item.href);
          return (
            <Link key={item.href} href={item.href} onClick={onNavClick(item.href)} aria-current={isActiveHref(pathname, item.href) ? "page" : undefined} className={TAB + (active ? TAB_ACTIVE : TAB_IDLE)}>
              <span className="relative flex">
                <Icon className={TAB_ICON} />
                {item.liveDot && <LiveDot ringClassName={active ? "border-[#2563EB]" : "border-[#0A1530]"} />}
              </span>
              {item.label}
              {item.slipBadge && <SlipBadge count={slipSize} tone="bar" />}
            </Link>
          );
        })}
      </nav>

      <div className="ml-auto flex items-center gap-3 max-md:gap-2 max-[379px]:gap-1.5">
        {/* Below 768px: a 56x46 square, the bolt over "Catalog" (the review badge on its corner). 768-1023px: the bolt and the full
            label. 1024-1279px: the bolt and "Catalog", 14px. From 1280px: 15px. The link's accessible name is always the full one. */}
        <a
          href="/picks/import"
          aria-label={"Drop Catalog" + (reviewCount > 0 ? ", " + reviewCount + " to review" : "")}
          className={HEADER_ACTION + " md:h-10 md:gap-2 md:px-4 lg:max-xl:px-3 lg:max-xl:text-[14px]"}
        >
          <LightningIcon />
          <span aria-hidden="true" className={HEADER_ACTION_LABEL + " md:text-[15px] lg:max-xl:text-[14px]"}>
            <span className="max-md:hidden lg:max-xl:hidden">Drop </span>Catalog
          </span>
          {reviewCount > 0 && (
            <span
              aria-hidden="true"
              className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-semibold text-[#6D28D9] max-md:absolute max-md:-right-1.5 max-md:-top-1.5 max-md:shadow"
            >
              {reviewCount}
            </span>
          )}
        </a>

        {/* Below 768px only: the Parlay Generator, Drop Catalog's twin. Not prefetched, so showing it costs no request.
            Active is an outline, not a ring: the glow animation owns box-shadow. */}
        <Link
          href="/parlay"
          prefetch={false}
          onClick={onNavClick("/parlay")}
          aria-label="Parlay Generator"
          aria-current={isActiveHref(pathname, "/parlay") ? "page" : undefined}
          className={HEADER_ACTION + " md:hidden" + (isActiveHref(shownPath, "/parlay") ? " outline outline-2 outline-white" : "")}
        >
          <ParlayIcon className="h-4 w-4" />
          <span aria-hidden="true" className={HEADER_ACTION_LABEL}>
            Parlay
          </span>
        </Link>

        <div ref={triggerWrapRef} className="contents">
        {/* Below 768px: the account avatar (the page links are in the bottom tab bar). */}
        <button
          ref={avatarRef}
          type="button"
          aria-label="Account menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((v) => !v)}
          className={
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-500 text-[15px] font-semibold text-white transition hover:bg-brand-600 md:hidden " +
            (open ? "ring-2 ring-white/60" : "")
          }
        >
          <span aria-hidden="true">{(user.name ?? user.email).charAt(0).toUpperCase()}</span>
        </button>

        <button
          ref={buttonRef}
          type="button"
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((v) => !v)}
          className={
            "hidden h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-[#2A3A60] text-[#C9D3E6] transition hover:bg-white/5 hover:text-white md:flex " +
            (open ? "bg-white/10 text-white" : "")
          }
        >
          <MenuIcon />
        </button>
        </div>
      </div>

      {open && <HeaderMenu ref={menuRef} id={menuId} user={user} showAdminOps={showAdminOps} adminAlertCount={adminAlertCount} slipSize={slipSize} onNavigate={() => setOpen(false)} />}
    </div>
    </header>
  );
}
