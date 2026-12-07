import { requireSession } from "@/server/auth-session";
import { easternDefaultDayKey } from "@/lib/dates";
import { readLiveSnapshotRange, readLiveSnapshotRows } from "@/server/data/live-snapshots";
import { liveSnapshotsGet, liveSnapshotsPost, type LiveSnapshotsDeps } from "@/server/live-snapshots-response";

export const dynamic = "force-dynamic";

// The /picks Momentum card's Live line (components/picks/live-portfolio.tsx), and the multi-day
// range read. Read on page load and when the tab comes back into view (never polled). Written only by
// the live-snapshots cron; POST is gone (410). See live-snapshots-response.ts.
const deps: LiveSnapshotsDeps = {
  requireSession,
  currentDayKey: () => easternDefaultDayKey(new Date()),
  read: readLiveSnapshotRows,
  readRange: readLiveSnapshotRange,
};

export async function GET(request: Request) {
  return liveSnapshotsGet(request, deps);
}

export async function POST() {
  return liveSnapshotsPost();
}
