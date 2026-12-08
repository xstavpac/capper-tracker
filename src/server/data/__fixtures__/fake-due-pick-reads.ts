// A stand-in for prisma.$queryRaw serving the grading pass's due-pending read
// (grading.ts readDueCandidatePicks, and readDuePendingPicks' count) over an
// in-memory picks table, for the fake-Prisma grading tests. It reads the bound
// values off the statement by the SQL each one follows - scope (sportId /
// userId), the gameTime bounds, the backoff `now`, LIMIT - and applies them the
// way Postgres would: PENDING, not MLP, inside the bounds, no failure row whose
// nextAttemptAt is ahead, oldest first, at most LIMIT; only the grading columns
// come back. A bound value after SQL it doesn't know throws, so a new filter
// can't be silently ignored. Every call is logged.
//
// A finals-first read (the cron's gate, grading.ts finalsFirstSql) keeps a row
// only when `gate` says a final could be its game, or it is past the fallback.
// The fake does not re-implement the SQL match: the real gate is tested against
// Postgres in finals-first-gate-acceptance-test.ts.
import { GRADING_PICK_SELECT } from "@/server/data/grading";

type Row = Record<string, unknown> & { id: string; gameTime: Date; status?: string; betType?: string; sportId?: string; userId?: string };
export type DueRead = {
  kind: "read" | "count";
  sportId?: string;
  userId?: string;
  gte: Date;
  lte: Date;
  now: Date;
  limit?: number;
  // Set on a finals-first read only.
  gateSportKey?: string;
  fallbackLte?: Date;
};

const BINDS: [RegExp, keyof DueRead][] = [
  [/p\."sportId" = $/, "sportId"],
  [/p\."userId" = $/, "userId"],
  [/p\."gameTime" >= $/, "gte"],
  [/r\."sportKey" = $/, "gateSportKey"],
  // Before the plain upper bound: the gate's fallback ends the same way.
  [/OR p\."gameTime" <= $/, "fallbackLte"],
  [/p\."gameTime" <= $/, "lte"],
  [/f\."nextAttemptAt" > $/, "now"],
  [/LIMIT $/, "limit"],
];

export function parseDueRead(sql: { strings: readonly string[]; values: readonly unknown[] }): DueRead {
  const text = sql.strings.join("?");
  if (!/NOT EXISTS \(SELECT 1 FROM pick_grade_failures f/.test(text)) throw new Error("fake $queryRaw: not the due-pending read: " + text.slice(0, 80));
  const out: Record<string, unknown> = { kind: /^\s*SELECT count\(\*\)/.test(text) ? "count" : "read" };
  sql.values.forEach((v, i) => {
    const before = sql.strings[i].replace(/\s+/g, " ");
    const bind = BINDS.find(([re]) => re.test(before));
    if (!bind) throw new Error("fake $queryRaw: unsupported bound value after: " + before.slice(-60));
    const [, key] = bind;
    // Timestamps are bound as ISO strings (grading.ts utc()).
    out[key] = key === "gte" || key === "lte" || key === "now" || key === "fallbackLte" ? new Date(v as string) : v;
  });
  return out as DueRead;
}

// failures: pickId -> nextAttemptAt (null = a legacy row, due).
export function fakeDuePickReads(
  rows: () => Row[],
  log: DueRead[] = [],
  failures: () => Map<string, Date | null> = () => new Map(),
  gate: (row: Row) => boolean = () => false
) {
  return async (sql: { strings: readonly string[]; values: readonly unknown[] }) => {
    const q = parseDueRead(sql);
    log.push(q);
    const t = (d: Date) => d.getTime();
    const hits = rows()
      .filter((r) => (r.status ?? "PENDING") === "PENDING" && r.betType !== "MLP")
      .filter((r) => (q.sportId === undefined || r.sportId === q.sportId) && (q.userId === undefined || r.userId === q.userId))
      .filter((r) => t(r.gameTime) >= t(q.gte) && t(r.gameTime) <= t(q.lte))
      .filter((r) => !q.fallbackLte || gate(r) || t(r.gameTime) <= t(q.fallbackLte))
      .filter((r) => {
        const next = failures().get(r.id);
        return !(next instanceof Date && t(next) > t(q.now));
      });
    if (q.kind === "count") return [{ n: hits.length }];
    const ordered = q.limit === undefined ? hits : [...hits].sort((a, b) => t(a.gameTime) - t(b.gameTime)).slice(0, q.limit);
    return ordered.map((r) => Object.fromEntries(Object.keys(GRADING_PICK_SELECT).map((k) => [k, r[k] ?? null])));
  };
}
