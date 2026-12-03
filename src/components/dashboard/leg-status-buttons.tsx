"use client";

import { useState } from "react";
import { updateLegStatusAction } from "@/server/actions/parlays";
import type { PickStatus } from "@prisma/client";

// Mirrors PickStatusButtons exactly (same statuses, same styling) - a leg is
// graded/correctable the same way a Pick is. The one difference: setting a
// leg's status also re-evaluates its parent (a parlay, or an MLP pick - see
// updateLegStatus, parlays.ts), which this component doesn't need to know
// about - it's a server-side effect of the same action call.
// allowChange: a graded leg keeps a "Change" link that opens the buttons again (an MLP's legs - a correction there
// re-settles the MLP, which is in the capper's record). onChanged: after a status was saved.
export function LegStatusButtons({
  legId,
  status,
  allowChange = false,
  onChanged,
}: {
  legId: string;
  status: PickStatus;
  allowChange?: boolean;
  onChanged?: () => void;
}) {
  const [current, setCurrent] = useState(status);
  const [updating, setUpdating] = useState(false);
  const [changing, setChanging] = useState(false);

  if (current !== "PENDING" && !changing) {
    const label =
      current === "WIN" ? "Win" : current === "LOSS" ? "Loss" : current === "PUSH" ? "Push" : "Cancelled";
    const colorClass =
      current === "WIN"
        ? "text-emerald-600 dark:text-emerald-400"
        : current === "LOSS"
          ? "text-red-600 dark:text-red-400"
          : "text-muted-foreground";
    return (
      <span className="inline-flex items-center gap-2">
        <span className={"text-xs font-medium " + colorClass}>{label}</span>
        {allowChange && (
          <button type="button" onClick={() => setChanging(true)} className="text-[11px] font-medium text-muted-foreground underline hover:text-foreground">
            Change
          </button>
        )}
      </span>
    );
  }

  async function setStatus(newStatus: PickStatus) {
    setUpdating(true);
    const result = await updateLegStatusAction(legId, newStatus);
    setUpdating(false);
    if (result.success) {
      setCurrent(newStatus);
      setChanging(false);
      onChanged?.();
    }
  }

  return (
    <div className="flex gap-1">
      <button
        disabled={updating}
        onClick={() => setStatus("WIN")}
        className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-600 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-400 dark:hover:bg-emerald-500/25 disabled:opacity-50"
      >
        Win
      </button>
      <button
        disabled={updating}
        onClick={() => setStatus("LOSS")}
        className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-100 dark:bg-red-500/15 dark:text-red-400 dark:hover:bg-red-500/25 disabled:opacity-50"
      >
        Loss
      </button>
      <button
        disabled={updating}
        onClick={() => setStatus("PUSH")}
        className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-border disabled:opacity-50"
      >
        Push
      </button>
      {allowChange && current !== "PENDING" && (
        <button
          disabled={updating}
          onClick={() => setStatus("PENDING")}
          className="rounded-full px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
        >
          Pending
        </button>
      )}
    </div>
  );
}
