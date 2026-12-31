// Imports a capper's MLPs (lib/mlp.ts) from the typed-text import screen: each MLP becomes ONE picks row (betType MLP)
// with its legs as Leg rows (pickId), written in the same transaction (insertPicksInTransaction). Never a parlay_bets
// row, never single picks.
//
// Each leg is resolved exactly like a single pick: resolveGameAndOdds (its own league, game, side and price) and the
// shared prop parser (parseAnyPlayerProp) for a player prop. An MLP is saved only when EVERY leg matched a game - a leg
// with no game could never be graded, so the MLP would stay pending forever.
//
// The pick row: betDetail = the line as written, odds = the price written for the MLP else the legs' combined price,
// units from the line, gameTime = the earliest leg's, sportId = the FIRST leg's league (mixed leagues too), teams =
// "N-leg MLP" / "-" (on no game card). It counts in the capper's overall record only (stats.ts pickCategory "MLP").
import { revalidatePath, revalidateTag } from "next/cache";
import type { Period } from "@prisma/client";
import { cacheKeys } from "@/lib/cache-keys";
import { importRowCapError } from "@/lib/import-limits";
import { importLine, parseAnyPlayerProp } from "@/lib/bet-line";
import { parseNbaProp } from "@/lib/nba-prop";
import { isInvalidOdds } from "@/lib/pick-validation";
import { MLP_AWAY_TEAM, MLP_BET_TYPE, MLP_DEFAULTED_ODDS, mlpHomeTeam, mlpLegOdds, mlpPrice } from "@/lib/mlp";
import { createRequestOddsLoader } from "@/server/data/odds";
import { createPricingOddsLoader } from "@/server/data/fresh-odds";
import { declareImportItems, resolveGameAndOdds, type ResolvableItem } from "@/server/data/bulk-import-core";
import { insertPicksDeduped, type DedupPickRow } from "@/server/data/pick-dedup";
import { fanOutImportedPicks } from "@/server/data/pick-recipients";
import { revalidateLivePulse } from "@/server/data/live-pulse-invalidation";
import { revalidateCapperRoster } from "@/server/data/capper-roster";
import type { MlpLegInsert } from "@/server/data/subscriptions";

// One leg, as the parser read it (a single pick's fields, without capper and units - those are the MLP's).
export type MlpImportLeg = ResolvableItem & { period: Period };

export type MlpImportItem = {
  capperName: string;
  units: number;
  // The line as written ("Hornets ML + Knicks ML + Baylor ML MLP") - the pick's betDetail.
  lineText: string;
  // The price written for the whole MLP, else null (the legs' combined price is used).
  statedOdds: number | null;
  legs: MlpImportLeg[];
};

export type MlpImportResult =
  | {
      success: true;
      imported: number;
      // MLPs not saved because a leg matched no game (the line as written, with the leg).
      unmatched: string[];
      duplicates: string[];
      errors: string[];
      pickLimitBlocked?: { message: string };
    }
  | { success: false; error: string };

// A leg's insert row from its resolution: the same fields importPicksForUser stores on a single pick.
function legRow(leg: MlpImportLeg, r: Awaited<ReturnType<typeof resolveGameAndOdds>>): MlpLegInsert {
  const playerProp = leg.betType === "PLAYER_PROP" ? parseAnyPlayerProp(leg.description, leg.sportName) : null;
  const ungradedNbaProp =
    leg.betType === "PLAYER_PROP" && !playerProp && leg.sportName.toUpperCase() === "NBA" ? parseNbaProp(leg.description) : null;
  return {
    sportName: leg.sportName,
    homeTeam: r.homeTeam,
    awayTeam: r.awayTeam,
    betType: leg.betType,
    // The namesake check may have moved the leg to another school's game and renamed the school in its text.
    betDetail: r.league.description ?? leg.description,
    // NULL when no price was found at the leg's exact line and side - never the -110 placeholder.
    odds: mlpLegOdds(r.odds, r.oddsSource),
    line: importLine(leg.betType, leg.description) ?? leg.inferredLine ?? null,
    period: leg.period,
    gameTime: r.gameTime,
    pickedSide: r.pickedSide ?? null,
    playerName: playerProp?.playerName ?? ungradedNbaProp?.playerName ?? null,
    propMarket: playerProp?.propMarket ?? null,
    gameNumber: r.resolvedGameNumber ?? null,
  };
}

// Pure: the MLP's pick row from its legs. The price written for the MLP (STATED); else the legs' combined price
// (MARKET); else - a leg with no recorded price - the -110 placeholder marked DEFAULTED, as an unpriced single gets.
// null only when a written price is not a usable price.
export function mlpPickRow(item: MlpImportItem, legs: MlpLegInsert[]): DedupPickRow | null {
  const priced = mlpPrice(item.statedOdds, legs.map((l) => l.odds));
  if (item.statedOdds !== null && (priced === null || isInvalidOdds(priced))) return null;
  const marketOdds = priced !== null && !isInvalidOdds(priced) ? priced : null;
  const odds = marketOdds ?? MLP_DEFAULTED_ODDS;
  const oddsSource = item.statedOdds !== null ? "STATED" : marketOdds !== null ? "MARKET" : "DEFAULTED";
  const gameTime = new Date(Math.min(...legs.map((l) => l.gameTime.getTime())));
  return {
    capperName: item.capperName,
    sportName: legs[0].sportName,
    homeTeam: mlpHomeTeam(legs.length),
    awayTeam: MLP_AWAY_TEAM,
    betType: MLP_BET_TYPE,
    betDetail: item.lineText,
    odds,
    oddsSource,
    line: null,
    period: "FULL_GAME",
    units: item.units,
    gameTime,
    mlpLegs: legs,
    overrideDuplicate: false,
    raw: item.lineText,
  };
}

export async function importMlpsForUser(userId: string, items: MlpImportItem[]): Promise<MlpImportResult> {
  const capError = importRowCapError(items.reduce((n, item) => n + item.legs.length, 0));
  if (capError) return { success: false, error: capError };

  const getOdds = createRequestOddsLoader();
  // Every leg of every MLP, named before the first resolves: one odds read per sport-day for the whole import.
  declareImportItems(getOdds, items.flatMap((item) => item.legs));
  const pricing = createPricingOddsLoader(getOdds);
  const unmatched: string[] = [];
  const errors: string[] = [];
  const rows: DedupPickRow[] = [];

  for (const item of items) {
    const label = item.capperName + " - " + item.lineText;
    if (!item.capperName.trim()) {
      errors.push(label + ": Capper name is required.");
      continue;
    }
    if (item.legs.length < 2) {
      errors.push(label + ": Only " + item.legs.length + " leg found in this MLP.");
      continue;
    }
    try {
      const resolved = await Promise.all(
        // leagueCheck off: a leg keeps its parsed league (stored with its own sport, no review path to hold one in).
        item.legs.map((leg) => resolveGameAndOdds(leg, getOdds, { retryOnMiss: true, altLines: true, buyPropOdds: true, pricing, leagueCheck: false, signCheck: false }))
      );
      const missing = resolved.findIndex((r) => !r.resolvable || !r.matched);
      if (missing >= 0) {
        unmatched.push(label + " (leg " + (missing + 1) + ": " + item.legs[missing].description + ")");
        continue;
      }
      const legs = item.legs.map((leg, k) => legRow(leg, resolved[k]));
      const badLeg = legs.findIndex((l) => l.odds !== null && isInvalidOdds(l.odds));
      if (badLeg >= 0) {
        errors.push(label + ": leg " + (badLeg + 1) + " has no valid odds.");
        continue;
      }
      const row = mlpPickRow(item, legs);
      if (!row) {
        errors.push(label + ": couldn't work out the MLP's price.");
        continue;
      }
      rows.push(row);
    } catch (err) {
      errors.push(label + ": " + (err instanceof Error ? err.message : "failed"));
    }
  }

  let result;
  try {
    result = await insertPicksDeduped(userId, rows);
  } catch (err) {
    console.error("[importMlpsForUser] insert failed - no MLP imported", err);
    return { success: false, error: "The MLPs could not be saved, so none were imported. Please try again." };
  }
  if (!result.allowed) {
    return { success: true, imported: 0, unmatched, duplicates: [], errors, pickLimitBlocked: { message: result.message } };
  }
  const duplicates = result.skippedDuplicates.map((d) => d.capperName + " - " + d.label);

  // Recipient copies: the copy row is this row, legs included (insertPicksInTransaction writes them).
  if (result.created.length > 0) {
    await fanOutImportedPicks(
      userId,
      result.insertedIndexes.map((rowIndex, k) => ({ row: rows[rowIndex], sourcePickId: result.created[k].id }))
    ).catch((err) => console.error("[pick-recipients] MLP fan-out threw - source import unaffected", err instanceof Error ? err.message : err));
    revalidateLivePulse(userId, result.insertedIndexes.map((i) => rows[i].gameTime));
  }
  revalidateTag(cacheKeys.dashboard(userId));
  if (result.cappersAdded > 0) revalidateCapperRoster(userId);
  // No revalidatePath("/dashboard") or ("/cappers") here: in Next 14 that clears the implicit page tag, so EVERY
  // cached read on the next /dashboard or /cappers render (stats pages, layout reads) becomes a blocking rebuild
  // (~4 s on the free Supabase server). Those pages' stats catch up through their 60 s TTL instead
  // (docs/cache-invalidation-contract.md, "Imports and page paths").
  revalidatePath("/picks");
  return { success: true, imported: result.created.length, unmatched, duplicates, errors };
}
