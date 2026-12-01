import { requireSession } from "@/server/auth-session";
import { easternDefaultDayKey } from "@/lib/dates";
import { insertLiveSnapshot, readLiveSnapshotRows } from "@/server/data/live-snapshots";
import { liveSnapshotsGet, liveSnapshotsPost, type LiveSnapshotsDeps } from "@/server/live-snapshots-response";

export const dynamic = "force-dynamic";

// The /picks Momentum card's Live line (components/picks/live-portfolio.tsx).
// Read on page load and when the tab comes back into view (never polled);
// written by an open, unfiltered tab on a final and at most every 5 minutes.
// See live-snapshots-response.ts.
const deps: LiveSnapshotsDeps = {
  requireSession,
  currentDayKey: () => easternDefaultDayKey(new Date()),
  read: readLiveSnapshotRows,
  insert: insertLiveSnapshot,
};

export async function GET(request: Request) {
  return liveSnapshotsGet(request, deps);
}

export async function POST(request: Request) {
  return liveSnapshotsPost(request, deps);
}
