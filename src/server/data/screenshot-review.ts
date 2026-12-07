// Parks a screenshot import's unanswered questions in the review queue, as one SCREENSHOT ingest batch. The same
// draft builder as the unattended imports (buildReviewDrafts): every possible answer is matched to its game and priced
// here, with the typed import's matching rules (no realTimeIngest, no day rule). Written in one transaction, keyed by
// the request id, so a retry adds nothing twice. The batch stores the extracted text - never the image.
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { easternDateKey } from "@/lib/dates";
import { isPlayerAmbiguityKey } from "@/lib/parse-catalog";
import { MAX_SCREENSHOT_QUESTIONS, type ScreenshotQuestion } from "@/lib/screenshot-review";
import { createPickRowResolver } from "@/server/data/bulk-import-core";
import { toItem, type CatalogQuestion } from "@/server/data/catalog-import-orchestrator";
import { buildReviewDrafts, reviewDraftsToRows } from "@/server/data/ingest-review";
import { revalidateReviewQueue } from "@/server/data/ingest-review-queue";

const MAX_TEXT_LENGTH = 20_000;

export type ParkScreenshotInput = {
  requestId: string;
  // The (edited) extracted text the questions came from.
  text: string;
  // What the same import saved, for the batch row's counts.
  importedCount: number;
  questions: ScreenshotQuestion[];
};

export type ParkScreenshotResult =
  // queued / notQueued: indexes into the request's questions. notQueued = nothing could be asked about it.
  | { ok: true; queued: number[]; notQueued: { index: number; reason: string }[] }
  | { ok: false; error: "invalid" | "failed" };

const BET_TYPES = new Set(["SPREAD", "MONEYLINE", "TOTAL", "TEAM_TOTAL", "PLAYER_PROP", "NRFI"]);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isName = (v: unknown, max: number) => isText(v, max) && v.trim() !== "";

// The request is the signed-in user's own picks (the same trust as bulkImportPicksAction's items); this only keeps a
// malformed one from reaching the matcher.
function isQuestion(q: unknown): q is ScreenshotQuestion {
  if (!q || typeof q !== "object") return false;
  const { type, pick } = q as { type?: unknown; pick?: Record<string, unknown> };
  if (!pick || typeof pick !== "object") return false;
  if (!isName(pick.capperName, 200) || !isText(pick.raw, 500) || !isText(pick.description, 500) || !isText(pick.sportName, 60)) return false;
  if (!BET_TYPES.has(pick.betType as string) || !Number.isFinite(pick.odds) || !Number.isFinite(pick.units)) return false;
  if (!Array.isArray(pick.teamNicknames) || !pick.teamNicknames.every((n) => isText(n, 100))) return false;
  if (type === "AMBIGUOUS") {
    const options = pick.ambiguous;
    const suggestion = (q as { capperSuggestion?: unknown }).capperSuggestion;
    if (suggestion !== undefined && !isName(suggestion, 200)) return false;
    return (
      isName(pick.ambiguousKey, 200) &&
      Array.isArray(options) &&
      options.length > 0 &&
      options.length <= 20 &&
      options.every((o) => o && isName(o.label, 200) && isText(o.sport, 60) && isText(o.nickname, 200))
    );
  }
  if (type === "MISSING_TOTAL_LINE") {
    const { inferredLine, reason } = q as { inferredLine?: unknown; reason?: unknown };
    return Number.isFinite(inferredLine) && (reason === "missing" || reason === "garbled");
  }
  return type === "FAR_FUTURE_GAME";
}

export async function parkScreenshotQuestionsForUser(userId: string, input: ParkScreenshotInput, now: Date = new Date()): Promise<ParkScreenshotResult> {
  const { requestId, text, importedCount, questions } = input ?? ({} as ParkScreenshotInput);
  if (
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9-]{8,64}$/.test(requestId) ||
    !isText(text, MAX_TEXT_LENGTH) ||
    !Number.isInteger(importedCount) ||
    importedCount < 0 ||
    !Array.isArray(questions) ||
    questions.length === 0 ||
    questions.length > MAX_SCREENSHOT_QUESTIONS ||
    !questions.every(isQuestion)
  )
    return { ok: false, error: "invalid" };

  try {
    const sourceKey = `shot:${userId}:${requestId}`;
    // The same request again: report what the first one queued, write nothing.
    const alreadyParked = async () => (await prisma.ingestBatch.findUnique({ where: { sourceKey }, select: { id: true } })) !== null;
    if (await alreadyParked()) return { ok: true, queued: questions.map((_, i) => i), notQueued: [] };

    const resolve = createPickRowResolver();
    // The rows the loop below resolves, named up front (one odds read per sport-day for all of them).
    resolve.declare(questions.filter((q) => q.type !== "AMBIGUOUS" && q.type !== "MISSING_TOTAL_LINE").map((q) => toItem(q.pick, q.pick.capperName)));
    const asked: CatalogQuestion[] = [];
    const queued: number[] = [];
    const notQueued: { index: number; reason: string }[] = [];
    for (let index = 0; index < questions.length; index++) {
      const q = questions[index];
      if (q.type === "AMBIGUOUS") {
        const key = q.pick.ambiguousKey!;
        asked.push({
          type: isPlayerAmbiguityKey(key) ? "PLAYER_AMBIGUITY" : "AMBIGUOUS_TEAM",
          key,
          options: q.pick.ambiguous!,
          pick: q.pick,
          ...(q.capperSuggestion ? { capperSuggestion: q.capperSuggestion } : {}),
        });
      } else if (q.type === "MISSING_TOTAL_LINE") {
        asked.push({ type: q.type, pick: q.pick, inferredLine: q.inferredLine, reason: q.reason });
      } else {
        const r = await resolve(toItem(q.pick, q.pick.capperName));
        if (!r.ok) {
          notQueued.push({ index, reason: r.reason });
          continue;
        }
        asked.push({ type: q.type, pick: q.pick, row: r.row });
      }
      queued.push(index);
    }
    if (asked.length === 0) return { ok: true, queued, notQueued };

    const drafts = await buildReviewDrafts(asked);
    const day = easternDateKey(now);
    try {
      await prisma.$transaction(async (tx) => {
        const batch = await tx.ingestBatch.create({
          data: { sourceType: "SCREENSHOT", sourceKey, day, text, status: "PARTIAL", importedCount, pendingReviewCount: drafts.length },
          select: { id: true },
        });
        await tx.ingestReviewItem.createMany({ data: reviewDraftsToRows(batch.id, userId, day, drafts) });
      });
    } catch (err) {
      // Two copies of the request at once: the other one wrote the batch.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    }
    revalidateReviewQueue(userId);
    console.log("[screenshot-review]", { queued: queued.length, notQueued: notQueued.length });
    return { ok: true, queued, notQueued };
  } catch (err) {
    console.error("[screenshot-review] park failed", { name: err instanceof Error ? err.name : "unknown" });
    return { ok: false, error: "failed" };
  }
}
