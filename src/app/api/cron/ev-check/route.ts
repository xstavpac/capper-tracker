import { isAuthorizedCronRequest } from "@/server/data/refresh-rosters";
import { readDueSlots, runEvChecks } from "@/server/data/ev-check";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every minute (vercel.json): the +EV rechecks at T-20 and T-2 (server/data/ev-check.ts). Almost every run finds no
// game in either window: that is one aggregate query that returns no rows, then 204 - no pick rows read, no logging.
// Fails closed like refresh-rosters: with CRON_SECRET unset every request is rejected.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const now = new Date();
  const due = await readDueSlots(now);
  if (due.length === 0) return new Response(null, { status: 204 });

  // One compact line per sport for a run that fired: picks due, events returned, picks priced, unpriced by reason.
  const summary = await runEvChecks(now);
  for (const s of summary.sports) {
    console.log("[ev-check] sport", JSON.stringify({ at: now.toISOString(), sport: s.sportKey, due: s.picks, events: s.games ?? null, priced: s.priced ?? 0, unpriced: s.unpriced ?? {}, ...(s.alt ? { alt: s.alt } : {}), result: s.result }));
  }
  return Response.json(summary);
}
