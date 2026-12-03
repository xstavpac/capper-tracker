// Pure logic for catalog-import duplicate handling, split out so it's
// testable under tsx (the server action checkDuplicatePicksAction and the
// React form both transitively pull things - @/server/auth's React cache(),
// prisma - that can't load in the test runner).
//
// @prisma/client is imported type-only below (BetType) - erased at compile
// time, so it doesn't pull the Prisma client runtime into this file and
// doesn't break the tsx-loadable guarantee above.
//
// Two concerns, both dependency-free:
//   1. computeDuplicateFlags - the server's "is this pick a duplicate?"
//      decision: each resolved item is checked against BOTH the user's
//      already-logged picks (dbDuplicateLabel, decided by the caller) AND the
//      EARLIER items in the same paste. The DB-only check that this replaced
//      let a paste duplicate itself silently ("Clemson +6.5" / "Clemson +7"
//      pasted together are the same side-aware category, so neither one was
//      in the DB to match the other against).
//   2. isSkippedAsDuplicate / importButtonLabel - the form's rule that a
//      flagged duplicate is EXCLUDED by default (never silently imported),
//      and the button copy that surfaces the skip count instead of burying
//      it.

import type { BetType } from "@prisma/client";
import { parseAnyPlayerProp, type AnyPlayerPropMarket } from "@/lib/bet-line";
import { parseNbaProp } from "@/lib/nba-prop";
import { teamNamesMatch } from "@/lib/team-name-match";
import { normalizeName } from "@/lib/fuzzy-match";
import { nbaPlayerAliasName } from "@/lib/nba-player-aliases";
import { nflPlayerAliasName } from "@/lib/nfl-player-aliases";

export type DuplicateFlag = { message: string };

// Already-known player-prop identity, when the caller has it on hand without
// re-parsing (a real Pick row's own propMarket/playerName columns - see
// dedupCategory's PLAYER_PROP branch below). When the caller doesn't have
// this (a freshly-parsed batch item that was never a Pick row, or a legacy
// row predating those columns), pass null/undefined and dedupCategory falls
// back to extracting it itself from betDetail.
export type KnownPlayerProp = { propMarket: AnyPlayerPropMarket; playerName: string };

// pickCategory (server/data/stats.ts) deliberately collapses every TEAM_TOTAL
// pick into one bucket, "TEAM_TOTAL", regardless of which team or which side
// (over/under) - correct for its own purpose (one stats tile per sport, see
// its own comment), but not side-aware enough for "is this literally the
// same bet". checkDuplicatePicksAction reuses pickCategory's output as its
// same-bet key; without this, a newly-pasted "Auburn Over 44.5" false-
// positives against an already-logged "Georgia Under 21.5" on the very same
// game, since both reduce to plain "TEAM_TOTAL". This widens the dup-check
// key for TEAM_TOTAL (folding in pickedSide - the same HOME/AWAY field
// TEAM_TOTAL grading itself keys off, see schema.prisma's Pick.pickedSide
// comment - and over/under parsed from the bet's own text) and, the same
// way, for PLAYER_PROP (folding in propMarket + the player's name - see
// below). Every other bet type's pickCategory output is already side-aware
// and passes through unchanged.
// The player part of a prop's dedup key. A capper alias is mapped to the full name its league's alias
// table gives it, on the logged pick and the new one alike, so a pick logged as "SGA over 30.5 points"
// (before the importer stored the roster name) and the same pick pasted again as "Shai Gilgeous-Alexander
// ..." are one bet. The table is the sport's own - an NBA alias never maps for an NHL or NFL pick, CMC
// only for NFL - and nothing else is canonicalized (no roster, no surnames). Both sides then go through
// the same normalizeName, so punctuation and case cannot tell two spellings apart.
function dedupPlayerKey(playerName: string, sportName?: string | null): string {
  const sport = sportName?.toUpperCase();
  const full = sport === "NBA" ? nbaPlayerAliasName(playerName) : sport === "NFL" ? nflPlayerAliasName(playerName) : null;
  return normalizeName(full ?? playerName);
}

export function dedupCategory(
  category: string,
  betType: BetType,
  betDetail: string | null,
  pickedSide: "HOME" | "AWAY" | "DRAW" | null | undefined,
  knownPlayerProp?: KnownPlayerProp | null,
  // The pick's sport, for the text fallback only (see parseAnyPlayerProp). The KEY itself needs no
  // sport in it: two picks are only ever compared inside one game (isSameBet matches both team
  // names first), and no game has an NHL team and an NBA team in it - so an NHL "POINTS" key and an
  // NBA "POINTS" key never meet.
  sportName?: string | null
): string {
  // An MLP (lib/mlp.ts) is the same bet only as the same legs: its line as written, case and spacing folded. Its teams
  // ("2-leg MLP" / "-") and time say nothing about which MLP it is.
  if (betType === "MLP") return category + ":" + (betDetail ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (betType === "TEAM_TOTAL") {
    const detail = (betDetail ?? "").toLowerCase();
    const overUnder = detail.includes("over") ? "OVER" : detail.includes("under") ? "UNDER" : "UNK";
    return category + ":" + (pickedSide ?? "UNK") + ":" + overUnder;
  }
  if (betType === "PLAYER_PROP") {
    // pickCategory collapses most player-prop markets into one "TD_PROP"
    // bucket (only yardage / receptions have their own key - see its own
    // comment) and never tells players apart - so without this, a bare
    // category alone false-positives ANY two player props on the
    // same game against each other regardless of player or market (the
    // "Cam Skattebo TD" / "Darnell Mooney receiving yards" / "Isaiah Likely
    // receptions" report - three different players, three different markets,
    // one collapsed category). Prefers the caller's already-known
    // propMarket/playerName (a real Pick row's own stored columns - no need
    // to re-derive what's already there) and falls back to the same shared
    // parsePlayerProp extractor used at import time when the caller doesn't
    // have it (a freshly-parsed batch item, or a legacy row predating those
    // columns) - never a new, separate extraction.
    const known = knownPlayerProp ?? parseAnyPlayerProp(betDetail ?? "", sportName) ?? undefined;
    if (!known) {
      // An NBA prop with no graded market (triple-double, first basket) still names its player.
      const ungraded = sportName && sportName.toUpperCase() === "NBA" ? parseNbaProp(betDetail ?? "") : null;
      if (ungraded) return category + ":UNGRADED:" + dedupPlayerKey(ungraded.playerName, sportName);
      return category; // unparseable prop text - no worse than the old behavior
    }
    return category + ":" + known.propMarket + ":" + dedupPlayerKey(known.playerName, sportName);
  }
  return category;
}

// What makes two picks "the same bet on the same game" - the ONE definition
// shared by the import preview (checkDuplicatePicksAction), the server-side
// check that actually decides what is inserted (server/data/pick-dedup.ts) and
// the capper-merge report. The capper is compared by the caller.
export type BetIdentity = {
  homeTeam: string;
  awayTeam: string;
  gameTimeMs: number;
  // The Odds API sport key ("americanfootball_ncaaf") - turns on that league's
  // cross-feed alias rows in teamNamesMatch. Without it only accent / "St."
  // folding applies.
  sportKey?: string;
  period: string; // Pick.period
  betType?: BetType;
  // dedupCategory(pickCategory(...)) - null when pickCategory can't name a side
  // (a pick'em moneyline, a total with no over/under in its text).
  category: string | null;
  pickedSide?: "HOME" | "AWAY" | "DRAW" | null;
};

// False when a pick has nothing to compare on, so it can never be called a
// duplicate of anything (and nothing of it).
export function isComparableBet(b: Pick<BetIdentity, "betType" | "category" | "pickedSide">): boolean {
  return b.category !== null || (b.betType === "MONEYLINE" && Boolean(b.pickedSide));
}

// Same game: both team names agree across feed spellings (the score feed and
// the Odds API spell some teams differently, and one game can be resolved from
// either depending on how far ahead it is imported - an exact string compare
// let those through), home matched to home, within the game-time tolerance.
// Same bet: same game segment, then
//   - a MONEYLINE whose picked team is known on both sides is compared on that
//     team alone. FAV_ML / DOG_ML is derived from the price, and the price can
//     cross from favourite to underdog between two imports of the same pick.
//   - everything else on the side-aware category.
const flipSide = <T extends string | null | undefined>(side: T): T => (side === "HOME" ? "AWAY" : side === "AWAY" ? "HOME" : side) as T;

// b as seen from the other home/away orientation. Only the side-relative fields change; the
// category of every bet type but TEAM_TOTAL ("TEAM_TOTAL:HOME:OVER") is already side-neutral.
function mirrorBetIdentity(b: BetIdentity): BetIdentity {
  const category =
    b.category !== null && b.category.startsWith("TEAM_TOTAL:")
      ? b.category.replace(/^TEAM_TOTAL:(HOME|AWAY):/, (_m, side: string) => "TEAM_TOTAL:" + flipSide(side) + ":")
      : b.category;
  return { ...b, homeTeam: b.awayTeam, awayTeam: b.homeTeam, pickedSide: flipSide(b.pickedSide), category };
}

export function isSameBet(a: BetIdentity, b: BetIdentity, maxGameTimeDriftMs: number): boolean {
  if (a.period !== b.period) return false;
  if (Math.abs(a.gameTimeMs - b.gameTimeMs) > maxGameTimeDriftMs) return false;
  const sportKey = a.sportKey ?? b.sportKey;
  const sameWay = teamNamesMatch(a.homeTeam, b.homeTeam, sportKey) && teamNamesMatch(a.awayTeam, b.awayTeam, sportKey);
  // Either orientation: on a neutral-site game the feed that resolved one import (ESPN) and the one
  // that resolved the other (the Odds API) can name opposite homes, so a re-import of the same pick
  // arrives with the teams flipped. Home/away-relative parts of b (the ML pickedSide, a team total's
  // HOME/AWAY key) are mirrored into a's orientation before comparing - "Auburn ML" stays Auburn.
  const reversed = !sameWay && teamNamesMatch(a.homeTeam, b.awayTeam, sportKey) && teamNamesMatch(a.awayTeam, b.homeTeam, sportKey);
  if (!sameWay && !reversed) return false;
  if (reversed) b = mirrorBetIdentity(b);
  if (a.betType === "MONEYLINE" && b.betType === "MONEYLINE" && a.pickedSide && b.pickedSide) {
    return a.pickedSide === b.pickedSide;
  }
  return a.category !== null && a.category === b.category;
}

// A batch item already resolved to a real scheduled game + a comparable
// side-aware category. Items that couldn't be resolved that far are simply
// absent from the array passed in.
export type ResolvedDupCandidate = {
  index: number; // position in the original input array
  // An existing capper's id, or a stable "new:<normalized>" token for a
  // capper not yet saved - a brand-new capper can't have a DB duplicate but
  // CAN post the same pick twice in one paste.
  capperKey: string;
  capperName: string; // for the message
  homeTeam: string;
  awayTeam: string;
  gameTimeMs: number;
  // pickCategory key - SPREAD_PLUS, FAV_ML, OVER, ... null only for a moneyline
  // that is compared on its picked team instead (see isSameBet).
  category: string | null;
  // The three below feed isSameBet; optional so a caller that has none of them
  // gets the category-only comparison.
  sportKey?: string;
  betType?: BetType;
  pickedSide?: "HOME" | "AWAY" | "DRAW" | null;
  // The pick's game-segment scope (Pick.period). pickCategory only forks
  // OVER/UNDER/ML/SPREAD by period for FIRST_HALF, so without comparing this
  // too a "Q1 over 12.5" and a full-game "over 54.5" on the same matchup both
  // land in the OVER category and get wrongly flagged as duplicates of each
  // other. Same team pair + same category + DIFFERENT period is a different
  // bet and must never collide, no matter how close (or far) the lines are.
  period: string; // Pick.period - FULL_GAME, FIRST_HALF, SECOND_HALF, FIRST_QUARTER, ...
  description: string; // the pick's own text, for naming the earlier copy
  // Non-null only when the caller found this pick already logged for the
  // user (the DB check). Its value is the label of the existing pick.
  dbDuplicateLabel: string | null;
};

// One flag per item that duplicates either a logged pick or an earlier item
// in the same paste. Keyed by `index`. "First one wins": a DB match flags
// immediately; otherwise the item is matched against the earlier RESOLVED
// items (same capper + game + side-aware category + game-segment period, game
// times within `maxGameTimeDriftMs`). Every resolved item joins the running
// set whether or not it was flagged, so a third copy still matches the first.
export function computeDuplicateFlags(
  resolved: ResolvedDupCandidate[],
  maxGameTimeDriftMs: number
): Record<number, DuplicateFlag> {
  const flags: Record<number, DuplicateFlag> = {};
  const seen: ResolvedDupCandidate[] = [];

  for (const r of resolved) {
    if (r.dbDuplicateLabel) {
      flags[r.index] = {
        message: r.capperName + " already has a " + r.dbDuplicateLabel + " pick logged for this game.",
      };
    } else {
      const earlier = seen.find((e) => e.capperKey === r.capperKey && isSameBet(e, r, maxGameTimeDriftMs));
      if (earlier) {
        flags[r.index] = {
          message: r.capperName + ' already has "' + earlier.description + '" earlier in this paste - same game, same bet.',
        };
      }
    }
    seen.push(r);
  }

  return flags;
}

// The capper name a pick is checked and imported under: the saved capper the
// user confirmed a fuzzy match to, otherwise the pasted name. `choices` is
// keyed by the pasted name; `confirmedNew` is the form's "no, a new capper"
// marker. Pure so a caller that has just CHANGED a choice can pass the new map:
// the form's own state is not updated until the next render, and re-running the
// duplicate check from the same click with the old map sent the pasted name -
// which matches no saved capper, so those picks were never compared with the
// database at all.
export function resolveCapperName(choices: Record<string, string>, rawCapperName: string, confirmedNew: string): string {
  const choice = choices[rawCapperName];
  return choice && choice !== confirmedNew ? choice : rawCapperName;
}

export type DuplicateChoice = "import" | "skip";

// A flagged duplicate is left OUT of the import unless the user explicitly
// chose "Import anyway". "Skip" and never-answered both mean skip - the
// default is safe, and the never-answered case is exactly the one the
// end-of-import summary now names.
export function isSkippedAsDuplicate(hasFlag: boolean, choice: DuplicateChoice | undefined): boolean {
  return hasFlag && choice !== "import";
}

// The review screen's duplicate check is only a preview (the server decides
// what is inserted), but the import must not go ahead without it: while it
// runs the Import button is disabled, and a check that errored or timed out
// blocks the import with an error instead of letting every line through
// unflagged, which is what it used to do.
export type DuplicateCheckStatus = "idle" | "checking" | "failed";

export function duplicateCheckStatus(pendingChecks: number, failed: boolean): DuplicateCheckStatus {
  if (pendingChecks > 0) return "checking";
  return failed ? "failed" : "idle";
}

export function duplicateCheckBlocksImport(status: DuplicateCheckStatus): boolean {
  return status !== "idle";
}

export const DUPLICATE_CHECK_FAILED_MESSAGE =
  "The duplicate check failed, so nothing can be imported yet. Retry the check - importing without it could save picks twice.";

// How long the review screen waits for the duplicate check before treating it
// as failed.
export const DUPLICATE_CHECK_TIMEOUT_MS = 45_000;

// Rejects if `work` has not settled within `ms`.
export function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// Button copy: the count of picks that WILL import, plus - when there are any
// - how many are being skipped as duplicates, so that exclusion isn't
// silent at the point of clicking.
export function importButtonLabel(includedCount: number, skippedDuplicateCount: number): string {
  const base = "Import " + includedCount + " pick" + (includedCount === 1 ? "" : "s");
  if (skippedDuplicateCount <= 0) return base;
  return (
    base +
    " - " +
    skippedDuplicateCount +
    " skipped as duplicate" +
    (skippedDuplicateCount === 1 ? "" : "s")
  );
}
