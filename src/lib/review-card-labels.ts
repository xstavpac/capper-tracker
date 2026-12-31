// The review queue's wording that depends on the viewer's clock: the source line under each card's pick text and the
// ambiguous-team candidate labels. Pure, so the card renders the same text in a test as on the page; the component
// passes the time zone only after mount (the server's zone is not the viewer's).
import type { ReviewCardGame, ReviewCardSource } from "@/server/data/ingest-review-queue";

export function reviewSourceName(source: ReviewCardSource): string {
  if (source.type === "TELEGRAM") return "Telegram";
  if (source.type === "SCREENSHOT") return "Screenshot";
  return source.tokenName ?? "API token";
}

function timeText(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
}

function dayText(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", ...(timeZone ? { timeZone } : {}) });
}

// "Five Star · Telegram bot token · 2:14 AM". `timeZone` undefined = the runtime's zone (the browser's, after mount);
// local=false (before mount) leaves the time off so the server's render and the first client render agree.
export function reviewSourceLine(card: { capperName: string; source: ReviewCardSource; createdAt: string }, local: boolean, timeZone?: string): string {
  const parts = [card.capperName, reviewSourceName(card.source)];
  if (local) parts.push(timeText(card.createdAt, timeZone));
  return parts.join(" · ");
}

// "Detroit Lions (NFL) · vs GB Thu 12:30 PM" from the stored label "Detroit Lions (NFL)" (a near-miss capper's
// " - as X" suffix stays at the end). No stored game: the label as it is. Before mount the day and time are left off.
export function candidateLabel(label: string, game: ReviewCardGame | undefined, local: boolean, timeZone?: string): string {
  if (!game) return label;
  const cut = label.indexOf(" - as ");
  const base = cut === -1 ? label : label.slice(0, cut);
  const suffix = cut === -1 ? "" : label.slice(cut);
  const matchup = game.side === "HOME" ? "vs " + game.away : game.side === "AWAY" ? "at " + game.home : game.away + " @ " + game.home;
  const when = local ? " " + dayText(game.startsAt, timeZone) + " " + timeText(game.startsAt, timeZone) : "";
  return base + " · " + matchup + when + suffix;
}

// ---- the game-choice row ("Log to" chips) ----
// Pure, like the rest of this file: `local` false (before mount) leaves out everything that depends on the viewer's
// clock or zone, so the server render and the first client render print the same text. nowMs is the viewer's now.

type ChipGame = { commenceTime: string; status: "preview" | "live" | "final"; teamSide: "HOME" | "AWAY" | null; homeShort: string; awayShort: string };

function dayKeyIn(iso: string | number, timeZone?: string): string {
  return new Date(iso).toLocaleDateString("en-CA", timeZone ? { timeZone } : {});
}

// "Today" / "Tomorrow" / "Yesterday", else "Sat Dec 5". Empty before mount.
export function gameChipDay(iso: string, local: boolean, nowMs: number, timeZone?: string): string {
  if (!local) return "";
  const day = dayKeyIn(iso, timeZone);
  const shift = (n: number) => dayKeyIn(nowMs + n * 86400000, timeZone);
  if (day === shift(0)) return "Today";
  if (day === shift(1)) return "Tomorrow";
  if (day === shift(-1)) return "Yesterday";
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) }).replace(",", "");
}

// "vs UMBC" (the pick's team is home), "@ UAlbany" (away), "UMBC @ Army" (a total / prop: no side).
export function gameChipOpponent(g: Pick<ChipGame, "teamSide" | "homeShort" | "awayShort">): string {
  if (g.teamSide === "HOME") return "vs " + g.awayShort;
  if (g.teamSide === "AWAY") return "@ " + g.homeShort;
  return g.awayShort + " @ " + g.homeShort;
}

// The chip's status pill: "Final", "Live", else the start time (after mount only; "" before).
export function gameChipStatus(g: Pick<ChipGame, "status" | "commenceTime">, local: boolean, timeZone?: string): string {
  if (g.status === "final") return "Final";
  if (g.status === "live") return "Live";
  return local ? timeText(g.commenceTime, timeZone) : "";
}

// The row's amber issue line for a game-choice row: "Game already finished today" / "Game already finished Mon Dec 1",
// or "Game is 3 days away" (from when the pick was received to the best match), or "Opponent doesn't match the line"
// (a slash matchup whose written opponent is not the matched game's), or "Spread sign looks flipped" (bulk-import-core.ts
// holdSpreadSign).
export function gameIssueText(
  info: { issue: "finished" | "far_future" | "opponent" | "spread_sign"; receivedAt: string; candidates: (ChipGame & { best: boolean })[] },
  local: boolean,
  nowMs: number,
  timeZone?: string
): string {
  const best = info.candidates.find((c) => c.best) ?? info.candidates[0];
  if (info.issue === "finished") {
    if (!best || !local) return "Game already finished";
    const day = gameChipDay(best.commenceTime, true, nowMs, timeZone);
    return "Game already finished " + (day === "Today" || day === "Yesterday" || day === "Tomorrow" ? day.toLowerCase() : day);
  }
  if (info.issue === "opponent") return "Opponent doesn't match the line";
  // The game is right; the reason (posted number vs the market's) is the row's first note line.
  if (info.issue === "spread_sign") return "Spread sign looks flipped";
  if (!best) return "Which game?";
  const n = Math.max(1, Math.round((Date.parse(best.commenceTime) - Date.parse(info.receivedAt)) / 86400000));
  return `Game is ${n} ${n === 1 ? "day" : "days"} away`;
}
