"use client";

import { useEffect, useRef, useState } from "react";
import { useResolvedTeam } from "@/components/teams/team-link";
import { collegeLogoUrls, legLogos, type LegLogoPick, type LegTeamMark } from "@/lib/parlay/leg-logos";

// The left slot of a Parlay Generator leg tile ("Option A"): the team's logo in a white circle, with the leg's
// rank as a small navy badge over its top-left corner. A total shows both teams' logos, smaller and overlapping
// (away, then home). Which mark(s), and each one's logo / fallback: lib/parlay/leg-logos.ts.
//
// The logo is decorative (the team names are printed beside it), so alt="" and aria-hidden. A plain <img> on
// ESPN's CDN with explicit width / height and loading="lazy" - never next/image, never proxied. A URL that fails
// moves to the next one, and after the last the coloured abbreviation circle shows: never a broken image.
//
// Sizes: the slot is 40px on mobile and 52px from sm up; a pair is two 24px / 32px circles inside the same slot.

const SLOT = "relative h-10 w-10 shrink-0 self-start sm:h-[52px] sm:w-[52px]";
const CIRCLE = "flex items-center justify-center overflow-hidden rounded-full";
const LOGO_FACE = "border border-[#E3E6EE] bg-white shadow-[0_1px_3px_rgba(15,20,32,0.10)] dark:border-white/15";
// CHIP / CHIP_PAIR: the Parlay Summary's "Most used today" chips (LegLogoChip) - one 28px circle, or two 20px.
type MarkSize = "BIG" | "SMALL" | "CHIP" | "CHIP_PAIR";
const BOX: Record<MarkSize, string> = {
  BIG: "h-10 w-10 sm:h-[52px] sm:w-[52px]",
  SMALL: "h-6 w-6 ring-2 ring-white sm:h-8 sm:w-8 dark:ring-card",
  CHIP: "h-7 w-7",
  CHIP_PAIR: "h-5 w-5 ring-2 ring-white dark:ring-card",
};
// The logo's padding inside its white circle (object-fit: contain).
const PAD: Record<MarkSize, string> = { BIG: "p-1.5 sm:p-2", SMALL: "p-[3px] sm:p-1", CHIP: "p-[3px]", CHIP_PAIR: "p-[2px]" };
const PX: Record<MarkSize, number> = { BIG: 52, SMALL: 32, CHIP: 28, CHIP_PAIR: 20 };

function abbrText(abbr: string, size: MarkSize): string {
  if (size === "CHIP_PAIR") return "text-[6px]";
  if (size === "CHIP") return abbr.length > 3 ? "text-[7px]" : "text-[9px]";
  if (size === "SMALL") return abbr.length > 3 ? "text-[7px] sm:text-[8px]" : "text-[8px] sm:text-[10px]";
  return abbr.length > 3 ? "text-[10px] sm:text-[12px]" : "text-[12px] sm:text-[14px]";
}

function Mark({ mark, size }: { mark: LegTeamMark; size: MarkSize }) {
  // College: ESPN's abbreviation and logo from the team list the page's team names already loaded ("" fetches
  // nothing). The logo only for an exact, same-league name match (collegeLogoUrls); otherwise the circle.
  const college = useResolvedTeam(mark.collegeSportKey ?? "", mark.collegeSportKey ? mark.team : "");
  const abbr = college?.abbreviation ? college.abbreviation.toUpperCase() : mark.abbr;
  const urls = mark.collegeSportKey ? collegeLogoUrls(mark, college) : mark.logos;
  const key = urls.join(" ");
  // Which URL is showing; reset when the leg's team changes (a swap).
  const [tried, setTried] = useState({ key, i: 0 });
  const i = tried.key === key ? tried.i : 0;
  const imgRef = useRef<HTMLImageElement>(null);
  const next = () => setTried({ key, i: i + 1 });

  // An image that failed before hydration never fires React's onError, so check once per URL.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) next();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per URL shown
  }, [key, i]);

  const px = PX[size];
  if (i < urls.length) {
    return (
      <span data-leg-logo="logo" data-team={mark.team} className={CIRCLE + " " + LOGO_FACE + " " + BOX[size] + " " + PAD[size]}>
        {/* eslint-disable-next-line @next/next/no-img-element -- ESPN CDN logo, decorative, see header */}
        <img
          ref={imgRef}
          src={urls[i]}
          alt=""
          aria-hidden="true"
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          onError={next}
          className="h-full w-full object-contain"
        />
      </span>
    );
  }
  return (
    <span
      data-leg-logo="fallback"
      data-team={mark.team}
      aria-hidden="true"
      style={{ backgroundColor: mark.color }}
      className={CIRCLE + " " + BOX[size] + " font-bold leading-none tracking-tight text-white " + abbrText(abbr, size)}
    >
      {abbr}
    </span>
  );
}

export function LegLogo({ n, pick }: { n: number; pick: LegLogoPick }) {
  const logos = legLogos(pick);
  return (
    <span data-leg-logos={logos.kind} className={SLOT}>
      {logos.kind === "ONE" ? (
        <Mark mark={logos.mark} size="BIG" />
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <Mark mark={logos.away} size="SMALL" />
          <span className="-ml-2 sm:-ml-3">
            <Mark mark={logos.home} size="SMALL" />
          </span>
        </span>
      )}
      <span
        data-leg-rank
        className="absolute -left-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-banner text-[10px] font-bold tabular-nums text-white ring-2 ring-white sm:h-[22px] sm:w-[22px] sm:text-[11px] dark:ring-card"
      >
        {n}
      </span>
    </span>
  );
}

// The Parlay Summary's chip logo: the same marks as a leg tile (one team, or both for a total), 28px, no rank badge.
export function LegLogoChip({ pick }: { pick: LegLogoPick }) {
  const logos = legLogos(pick);
  return (
    <span data-leg-logos={logos.kind} className="flex h-7 shrink-0 items-center">
      {logos.kind === "ONE" ? (
        <Mark mark={logos.mark} size="CHIP" />
      ) : (
        <>
          <Mark mark={logos.away} size="CHIP_PAIR" />
          <span className="-ml-1.5">
            <Mark mark={logos.home} size="CHIP_PAIR" />
          </span>
        </>
      )}
    </span>
  );
}
