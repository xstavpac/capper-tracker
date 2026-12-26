import { winUnits } from "@/lib/settle";

// How the viewer's picks on a finished game went, for the Live tab's Finals list: wins, losses,
// pushes, still-ungraded picks (grade-picks may not have run yet when a game first goes Final) and
// net units. Cancelled picks count for nothing. Pure, from the picks the board already holds.
export type FinalGameRecord = { wins: number; losses: number; pushes: number; pending: number; units: number };

type RecordPick = { status: "PENDING" | "WIN" | "LOSS" | "PUSH" | "CANCELLED"; units: number; odds: number };

export function finalGameRecord(picks: RecordPick[]): FinalGameRecord {
  const rec: FinalGameRecord = { wins: 0, losses: 0, pushes: 0, pending: 0, units: 0 };
  for (const p of picks) {
    if (p.status === "WIN") {
      rec.wins++;
      rec.units += winUnits(p.units, p.odds);
    } else if (p.status === "LOSS") {
      rec.losses++;
      rec.units -= p.units;
    } else if (p.status === "PUSH") rec.pushes++;
    else if (p.status === "PENDING") rec.pending++;
  }
  return rec;
}

export function sumFinalGameRecords(records: FinalGameRecord[]): FinalGameRecord {
  return records.reduce(
    (a, r) => ({ wins: a.wins + r.wins, losses: a.losses + r.losses, pushes: a.pushes + r.pushes, pending: a.pending + r.pending, units: a.units + r.units }),
    { wins: 0, losses: 0, pushes: 0, pending: 0, units: 0 }
  );
}

// "13-7", or "13-7-1" with pushes; null when nothing is graded yet.
export function formatWinLoss(r: FinalGameRecord): string | null {
  if (r.wins + r.losses + r.pushes === 0) return null;
  return r.wins + "-" + r.losses + (r.pushes > 0 ? "-" + r.pushes : "");
}
