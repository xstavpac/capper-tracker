"use server";

// My Parlays' actions. The user always comes from the session; the save request is rebuilt from a strict shape
// (parseSaveTicketInput) and a pick leg's bet is read from the user's own pick row. Information only: nothing here
// changes what the generator builds.
//
// The session and the DB layer are imported inside each action, not at the top: the Parlay components that import
// these actions are rendered under plain Node by their tests, where @/server/auth can't load (React's cache()).
import { parseSaveTicketInput } from "@/lib/parlay/my-parlays";
import type { MyParlaysData } from "@/server/data/my-parlays";
import type { EligibleUnused } from "@/lib/parlay/eligible-unused";

const session = () => import("@/server/auth");
const data = () => import("@/server/data/my-parlays");

export type SaveSentParlayResult = { ok: true; id: string; number: number } | { ok: false; error: string };

// The "Open FanDuel" tap. Never throws: a failed save is logged and reported, the FanDuel tab opens regardless.
export async function saveSentParlayAction(raw: unknown): Promise<SaveSentParlayResult> {
  try {
    const user = await (await session()).requireUser();
    const input = parseSaveTicketInput(raw);
    if (!input) return { ok: false, error: "invalid ticket" };
    const { saveSentParlay, revalidateMyParlays } = await data();
    const saved = await saveSentParlay(user.id, input);
    if (!saved) return { ok: false, error: "no legs left to save" };
    revalidateMyParlays(user.id);
    return { ok: true, ...saved };
  } catch (err) {
    console.error("[my-parlays] save failed", err instanceof Error ? err.message : String(err));
    return { ok: false, error: "Couldn't save this parlay." };
  }
}

// × "Didn't place it".
export async function deleteSentParlayAction(id: unknown): Promise<{ ok: boolean }> {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return { ok: false };
  try {
    const user = await (await session()).requireUser();
    const { deleteSentParlay, revalidateMyParlays } = await data();
    const deleted = await deleteSentParlay(user.id, id);
    if (deleted) revalidateMyParlays(user.id);
    return { ok: deleted };
  } catch (err) {
    console.error("[my-parlays] delete failed", err instanceof Error ? err.message : String(err));
    return { ok: false };
  }
}

// "Start fresh": every one of the user's parlays, open and settled. The user is the session's only; the tag busted
// covers the parlay list and Eligible picks unused.
export async function clearMyParlaysAction(): Promise<{ ok: boolean; deleted: number }> {
  try {
    const user = await (await session()).requireUser();
    const { clearSentParlays, revalidateMyParlays } = await data();
    const deleted = await clearSentParlays(user.id);
    revalidateMyParlays(user.id);
    return { ok: true, deleted };
  } catch (err) {
    console.error("[my-parlays] clear failed", err instanceof Error ? err.message : String(err));
    return { ok: false, deleted: 0 };
  }
}

// Eligible picks unused, read when the My Parlays panel opens (never on a generator render). minWinPct is the card's
// localStorage value and is clamped server-side; leagues are checked against Live's list.
export async function getEligibleUnusedAction(minWinPct: unknown, leagues: unknown): Promise<EligibleUnused | null> {
  try {
    const user = await (await session()).requireUser();
    return await (await import("@/server/data/my-parlays-eligible")).getEligibleUnused(user.id, minWinPct, leagues);
  } catch (err) {
    console.error("[my-parlays] eligible read failed", err instanceof Error ? err.message : String(err));
    return null;
  }
}

// The tickets and their pick-leg statuses, for a page that refreshes them after a save or delete.
export async function getMyParlaysAction(): Promise<MyParlaysData> {
  const user = await (await session()).requireUser();
  return (await data()).loadMyParlays(user.id);
}
