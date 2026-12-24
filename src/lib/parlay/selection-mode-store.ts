// Retired (2026-12): the Parlay Generator used to remember the last-used selection mode (Best / Diversified /
// Explore) in localStorage. The control is gone - the generator always draws at Best and rotates the pool with
// today's memory of sent parlays (selection.ts TODAY_USE_PENALTY_POINTS) - so nothing is read from storage any
// more. This module only tidies up: clearRetiredGeneratorStorage removes the old mode key and the even older
// reuse history, so they don't sit in a user's storage forever. A stored value is never read, so an old one can
// never change a build or throw.
//
// Best-effort: every call is in try/catch. Client-safe, no React; the storage is passed in so a test needs no window.

export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// The retired mode preference ("BEST" / "DIVERSIFIED" / "EXPLORE", per user). Removed, never read.
export const RETIRED_MODE_KEY = (userId: string) => `parlay-mode:v1:${userId}`;
// The browser-kept reuse history this module held before that (the last 10 parlays' legs, 24h). Removed, never read.
export const LEGACY_REUSE_HISTORY_KEY = (userId: string) => `parlay-reuse:v1:${userId}`;

const browserStore = (): KeyValueStore | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

// Removes this user's retired keys (other users' are left alone). Storage that is missing or throws is ignored.
export function clearRetiredGeneratorStorage(userId: string, store: KeyValueStore | null = browserStore()): void {
  for (const key of [RETIRED_MODE_KEY(userId), LEGACY_REUSE_HISTORY_KEY(userId)]) {
    try {
      store?.removeItem(key);
    } catch {
      // Unavailable - nothing to clean up.
    }
  }
}
