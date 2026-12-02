// Pure half of the ops console's red dots: each tab's rule turns that tab's
// small status read into a one-line reason, or null for no dot. The reads and
// the cache are in src/server/data/admin-status.ts; every number a rule
// compares against is in src/lib/admin-thresholds.ts. The rules themselves
// are listed in docs/design/ops-console.md.

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// The DB Monitor dot as the admin layout computes it (server/data/admin-status.ts): statements over the
// row threshold, judged from counters and the labels the daily snapshot stored
// (rowThresholdAlerts, lib/db-monitor.ts), with no statement text read. The page itself still
// shows every flag, the text-based ones included.
export function rowThresholdDotAlert(alerts: { label: string | null; reason: string }[]): string | null {
  if (alerts.length === 0) return null;
  const top = alerts[0];
  return `${plural(alerts.length, "statement")} over the row threshold; first: ${top.label ?? "Unlabeled"} - ${top.reason}`;
}

// A check that threw: still a dot, so a broken status read isn't silent.
export function checkFailedAlert(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err)).split("\n").filter(Boolean).pop() ?? "unknown error";
  return `Status check failed: ${msg.slice(0, 160)}`;
}
