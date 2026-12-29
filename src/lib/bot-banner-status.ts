// The Catalog Import automation banner's status pill, from the user's own active API tokens. Pure, so the page and
// its test share it. The pill never says picks are arriving until a token has actually been used.
//   none      - no active token: the endpoint is live, so "Ready to connect" is true
//   token     - a token exists but has never sent a pick: "Waiting for first pick"
//   receiving - a token sent a pick in the last 24 hours: "Receiving · 4 min ago"
//   quiet     - a token was used before, not in the last 24 hours: "Last pick 3 days ago"
import { formatLastUsed } from "@/lib/api-token-ui";

export type BotBannerState = "none" | "token" | "receiving" | "quiet";
export const RECEIVING_WINDOW_MS = 24 * 60 * 60 * 1000;

export function botBannerState(activeTokens: { lastUsedAt: Date | null }[], nowMs: number): { state: BotBannerState; lastUsedAt: Date | null } {
  if (activeTokens.length === 0) return { state: "none", lastUsedAt: null };
  const last = activeTokens.reduce<Date | null>((acc, t) => (t.lastUsedAt && (!acc || t.lastUsedAt > acc) ? t.lastUsedAt : acc), null);
  if (!last) return { state: "token", lastUsedAt: null };
  return { state: nowMs - last.getTime() <= RECEIVING_WINDOW_MS ? "receiving" : "quiet", lastUsedAt: last };
}

export function botBannerLabel(state: BotBannerState, lastUsedAt: Date | null, nowMs: number): string {
  if (state === "none") return "Ready to connect";
  if (state === "token") return "Waiting for first pick";
  // Short units, so the pill fits beside "Your ingest endpoint" the way the reference picture has it.
  const ago = formatLastUsed(lastUsedAt, nowMs).replace(/ minutes? ago$/, " min ago").replace(/ hours? ago$/, " hr ago");
  return state === "receiving" ? "Receiving · " + ago : "Last pick " + ago;
}

export function botBannerCta(state: BotBannerState): string {
  if (state === "none") return "Set up my bot";
  if (state === "token") return "Finish setup";
  return "Manage my bot";
}
