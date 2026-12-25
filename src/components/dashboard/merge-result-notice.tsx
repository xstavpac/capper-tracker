"use client";

import { useEffect, useState } from "react";
import { mergeResultDetail, mergeResultStorageKey, mergeResultTitle, type MergeSummary } from "@/lib/merge-result";

// One compact success line for a finished capper merge: a check, "Merged A into B", and the counts underneath.
export function MergeResultNotice({ summary, onDismiss }: { summary: MergeSummary; onDismiss?: () => void }) {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-[10px] border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 dark:border-emerald-500/30 dark:bg-emerald-500/10"
    >
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white" aria-hidden>
        <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-semibold text-emerald-900 dark:text-emerald-200">{mergeResultTitle(summary)}</p>
        <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80">{mergeResultDetail(summary)}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mr-1 shrink-0 rounded-md p-1 text-emerald-700/70 transition hover:bg-emerald-100 hover:text-emerald-900 dark:text-emerald-300/70 dark:hover:bg-emerald-500/20"
        >
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      )}
    </div>
  );
}

// On the surviving capper's page: shows the summary a merge started from the other capper's profile left in
// sessionStorage, until dismissed.
export function StoredMergeResultNotice({ capperId }: { capperId: string }) {
  const [summary, setSummary] = useState<MergeSummary | null>(null);

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(mergeResultStorageKey(capperId));
      if (stored) setSummary(JSON.parse(stored) as MergeSummary);
    } catch {
      // No storage, or an unreadable entry: nothing to show.
    }
  }, [capperId]);

  if (!summary) return null;
  return (
    <MergeResultNotice
      summary={summary}
      onDismiss={() => {
        try {
          window.sessionStorage.removeItem(mergeResultStorageKey(capperId));
        } catch {
          // ignore
        }
        setSummary(null);
      }}
    />
  );
}
