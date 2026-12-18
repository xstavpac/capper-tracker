"use client";

import { useRouter } from "next/navigation";

// The portal's day picker: a dropdown of the days the client can open (newest first). Changing it loads ?day=.
export function PortalDayNav({ days, current, labels }: { days: string[]; current: string; labels: Record<string, string> }) {
  const router = useRouter();
  return (
    <select
      aria-label="Day"
      value={current}
      onChange={(e) => router.push(`/portal?day=${e.target.value}`)}
      className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 focus:border-brand-600 focus:outline-none focus:ring-1 focus:ring-brand-600"
    >
      {days.map((d) => (
        <option key={d} value={d}>
          {labels[d] ?? d}
        </option>
      ))}
    </select>
  );
}
