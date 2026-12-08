// Screenshot import on Catalog Import: the limits, the shapes the browser and server share, the words, and the pure
// rules (which files are taken, how read text joins the editable box). No imports from server code - client-safe.

/** Screenshots one user can have read per Eastern-time day. */
export const SCREENSHOT_DAILY_CAP = 20;
export const SCREENSHOT_MAX_PER_DROP = 5;
/** Largest file the browser accepts, before shrinking. */
export const SCREENSHOT_MAX_INPUT_BYTES = 5 * 1024 * 1024;
/** Largest shrunk image uploaded and accepted by the server (server actions take 1 MB bodies). */
export const SCREENSHOT_MAX_UPLOAD_BYTES = 900 * 1024;
export const SCREENSHOT_MAX_EDGE_PX = 2000;
export const SCREENSHOT_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/**
 * One capper's picks as read from an image, as text-box lines (built in code from the structured reply - see
 * screenshot-structured.ts): one line per straight pick, and for a multi-leg slip a "2 leg parlay" line and one line
 * per leg. capper null = none visible above them.
 */
export type ScreenshotBlock = { capper: string | null; picks: string[] };

export type ScreenshotReadError = "invalid_image" | "daily_limit" | "unreadable" | "no_picks" | "too_long" | "unavailable" | "not_configured";

// pickCount: straight picks. parlayCount / legCount: multi-leg slips and their legs.
export type ScreenshotReadResult =
  | { ok: true; blocks: ScreenshotBlock[]; pickCount: number; parlayCount: number; legCount: number; checkLines?: string[]; left: number }
  | { ok: false; error: ScreenshotReadError; left: number | null };

export const DAILY_LIMIT_MESSAGE = `You've used all ${SCREENSHOT_DAILY_CAP} screenshot reads for today. They reset at midnight Eastern. You can still paste the picks as text.`;

export const READ_ERROR_MESSAGES: Record<ScreenshotReadError, string> = {
  invalid_image: "That file couldn't be read as an image. Use a PNG, JPG or WebP screenshot.",
  daily_limit: DAILY_LIMIT_MESSAGE,
  unreadable: "Couldn't read this image. Try a sharper or less cropped screenshot.",
  no_picks: "No picks found in this screenshot.",
  too_long: "There's too much in this screenshot to read in one go. Crop it into smaller pieces.",
  unavailable: "Screenshot reading isn't available right now. Try again shortly, or paste the picks as text. This didn't use a read.",
  not_configured: "Screenshot reading isn't configured. Paste the picks as text for now. This didn't use a read.",
};

export const readsLeftText = (left: number) => `${left} of ${SCREENSHOT_DAILY_CAP} screenshot reads left today`;

/** The files of one drop / paste / pick that will be read, and why each other one won't. */
export function selectScreenshotFiles<F extends { name: string; type: string; size: number }>(files: F[]): { accepted: F[]; rejected: string[] } {
  const accepted: F[] = [];
  const rejected: string[] = [];
  let overCount = 0;
  for (const f of files) {
    const name = f.name || "Pasted image";
    if (!(SCREENSHOT_TYPES as readonly string[]).includes(f.type)) rejected.push(`${name}: only PNG, JPG or WebP images can be read.`);
    else if (f.size > SCREENSHOT_MAX_INPUT_BYTES) rejected.push(`${name}: larger than 5 MB.`);
    else if (accepted.length >= SCREENSHOT_MAX_PER_DROP) overCount++;
    else accepted.push(f);
  }
  if (overCount > 0) rejected.push(`Up to ${SCREENSHOT_MAX_PER_DROP} images at a time: ${overCount} more ${overCount === 1 ? "was" : "were"} left out.`);
  return { accepted, rejected };
}

/**
 * Adds one image's read to the editable box without touching what the user already has there. Picks with no capper
 * go ABOVE everything: below an earlier header the parser would file them under that capper, which nobody said. At
 * the top it holds them back and asks for a capper, the same as for typed text.
 */
export function addBlocksToText(text: string, blocks: ScreenshotBlock[]): string {
  const orphans = blocks.filter((b) => b.capper === null).flatMap((b) => b.picks);
  const named = blocks.filter((b) => b.capper !== null).map((b) => [b.capper as string, ...b.picks].join("\n"));
  return [orphans.join("\n"), text.replace(/\s+$/, ""), ...named].filter((part) => part !== "").join("\n\n");
}
