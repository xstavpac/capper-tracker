"use client";

import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { buildTeamIndex, isCollegeTeamLeague, matchTeam, toTeamSportKey, type TeamIndex } from "@/lib/team-identity";
import { TeamProfileModal } from "@/components/teams/team-profile-modal";

// A team name that opens the team profile modal. (sportKey, name): the league as an Odds API key or a label
// ("icehockey_nhl" / "NHL") and the name as the page already prints it. Resolved with the same matching as
// resolveTeam (lib/team-identity.ts) against the cached team list, fetched ONCE per page load and shared by every
// TeamLink on it - no request per name. The pro list and each college league's list (NCAAF, NCAAB) are separate
// fetches, so a college list is only loaded on a page that shows a name from that league. A name that doesn't
// resolve (an unknown or ambiguous name, a league without profiles, the list not loaded yet) renders as plain
// text, exactly as before.
//
// It often sits inside a clickable card or row (a <button>, a <Link>), so it is a span with role="button", never
// a nested <button>/<a>, and a click / double-click / key press on it is stopped (and, inside a link, its
// navigation prevented) so the parent's own handler never fires. The modal stops its own events too.

// logoUrl: college lists only (the stored ESPN logo, read by the Parlay Generator's leg logos); absent on the pro list.
type IndexTeam = { sportKey: string; slug: string; displayName: string; shortName: string; abbreviation: string; aliases: string[]; logoUrl?: string | null };

// One promise per list: "" = the pro list, otherwise the college league's sportKey.
const indexPromises = new Map<string, Promise<TeamIndex<IndexTeam>>>();
function loadIndex(scope: string): Promise<TeamIndex<IndexTeam>> {
  let p = indexPromises.get(scope);
  if (!p) {
    p = fetch(scope ? "/api/teams/index?league=" + encodeURIComponent(scope) : "/api/teams/index")
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return buildTeamIndex(((await res.json()) as { teams: IndexTeam[] }).teams);
      })
      .catch((err) => {
        indexPromises.delete(scope); // a later mount may retry
        throw err;
      });
    indexPromises.set(scope, p);
  }
  return p;
}

// Names that didn't resolve on this page (league|name), for checking coverage from the console:
// window.__teamLinkMisses. Diagnostic only; nothing reads it.
const misses = new Set<string>();
function noteMiss(sportKey: string, name: string) {
  misses.add(sportKey + "|" + name);
  if (typeof window !== "undefined") (window as unknown as { __teamLinkMisses?: string[] }).__teamLinkMisses = Array.from(misses);
}

// Also read by the Parlay Generator's leg logos (components/parlay/leg-logo.tsx) for a college team's ESPN abbreviation and logo:
// the same shared list, so no extra request. An empty sportKey resolves nothing and fetches nothing.
export function useResolvedTeam(sportKey: string, name: string): IndexTeam | null {
  const league = toTeamSportKey(sportKey ?? "");
  const [team, setTeam] = useState<IndexTeam | null>(null);
  useEffect(() => {
    if (!league || !name) return;
    let live = true;
    loadIndex(isCollegeTeamLeague(league) ? league : "").then(
      (index) => {
        if (!live) return;
        const hit = matchTeam(index, league, name);
        if (!hit) noteMiss(league, name);
        setTeam(hit);
      },
      () => {} // the name just stays plain text
    );
    return () => {
      live = false;
    };
  }, [league, name]);
  return league ? team : null;
}

const stopAll = (e: SyntheticEvent) => {
  e.stopPropagation();
  e.preventDefault();
};

export function TeamLink({ sportKey, name, className = "", children }: { sportKey: string; name: string; className?: string; children?: ReactNode }) {
  const team = useResolvedTeam(sportKey, name);
  const [open, setOpen] = useState(false);
  const label = children ?? name;
  if (!team) return <span className={className}>{label}</span>;

  const openModal = (e: MouseEvent | KeyboardEvent) => {
    stopAll(e);
    setOpen(true);
  };
  return (
    <>
      <span
        role="button"
        tabIndex={0}
        data-team-link={team.slug}
        aria-label={`${team.displayName} team profile`}
        onClick={openModal}
        onDoubleClick={stopAll}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") openModal(e);
        }}
        onKeyUp={(e) => {
          if (e.key === " ") stopAll(e);
        }}
        className={className + " cursor-pointer underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"}
      >
        {label}
      </span>
      {open && <TeamProfileModal sportKey={team.sportKey} team={team.slug} name={team.displayName} onClose={() => setOpen(false)} />}
    </>
  );
}
