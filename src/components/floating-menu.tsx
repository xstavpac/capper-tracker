"use client";

// A row's "⋯" menu that floats above the whole page. It renders into document.body (a portal), so no row's
// stacking context or overflow can cover or clip it: on /picks each row's fade-in animation (picks-skin.css
// .pk-row, fill-mode both) makes every row its own stacking context, so a menu inside a row - however high its
// z-index - was painted under the rows after it, and their odds, badges and ⋯ took the clicks.
//
// Placed at the trigger: right edges aligned, just below it, or above it when there is no room below; kept on
// screen. Closes on a press outside the menu and the trigger, on Escape, and on any scroll or resize (it is
// positioned once, so it would otherwise drift from its row).
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 4;
const EDGE = 8;

// Where the menu goes for a trigger at `anchor` (viewport coordinates), for a menu w x h in a vw x vh viewport.
export function floatingMenuPosition(
  anchor: { top: number; bottom: number; right: number },
  menu: { w: number; h: number },
  viewport: { vw: number; vh: number }
): { top: number; left: number } {
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - menu.h;
  const top = below + menu.h > viewport.vh - EDGE && above >= EDGE ? above : below;
  const left = Math.min(Math.max(EDGE, anchor.right - menu.w), Math.max(EDGE, viewport.vw - EDGE - menu.w));
  return { top, left };
}

export function FloatingMenu({
  anchorRef,
  open,
  onClose,
  children,
  className = "w-44",
}: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // The latest onClose, so the listeners below are set once per open.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    setPos(floatingMenuPosition(anchor.getBoundingClientRect(), { w: menu.offsetWidth, h: menu.offsetHeight }, { vw: window.innerWidth, vh: window.innerHeight }));
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    const onMove = (e: Event) => {
      // A scroll inside the menu itself is not the page moving.
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      closeRef.current();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, anchorRef]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      // Hidden until measured, so it never flashes at the page's corner.
      style={{ position: "fixed", top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? "visible" : "hidden", zIndex: 1000 }}
      className={"rounded-xl border border-border bg-card p-1 shadow-lg " + className}
    >
      {children}
    </div>,
    document.body
  );
}
