// In-memory stand-in for the two raw odds_snapshots reads the import's request loader makes (odds-projections.ts):
//   - getBoardGamesProjection: today's / a past day's board, every top-level field, bookmakers trimmed;
//   - readOddsEvents: whole games of one (sportKey, fetchDate) by id, "batch" or "fallback".
// Pure tests that used to stub prisma.oddsSnapshot.findUnique with a day's full row install this with the same
// rows, so the import path still runs end to end without a database. Any other $queryRaw goes to the original.
//
// Recognised by statement text: the events read by its `/* odds-events:<kind> */` comment, the projection by its
// `AS games ... FROM odds_snapshots s` shape. Values: events [sportKey, fetchDate, eventIds]; the projection ends
// with [..., sportKey, fetchDate].
import type { OddsGame } from "../odds";

type SqlLike = { strings?: readonly string[]; sql?: string; values?: unknown[] };
export type OddsSqlRead =
  | { read: "projection"; sportKey: string; fetchDate: string }
  | { read: "events"; kind: "batch" | "fallback"; sportKey: string; fetchDate: string; ids: string[] }
  | { read: "summaries"; sportKey: string; fetchDate: string }
  | { read: "merge"; sportKey: string; fetchDate: string; updates: Record<string, OddsGame["bookmakers"]> };

const BOARD_MARKETS = new Set(["h2h", "spreads", "totals"]);

// The prop seeds' two statements (odds-projections.ts) are answered too:
//   - readOddsEventSummaries (`/* odds-event-summaries */`): id, teams, start, market keys - from the row;
//   - mergeOddsEventBookmakers (`/* odds-event-merge */`, values [updates json, sportKey, fetchDate]): applied with
//     the JS merge (mergePropBookmakersIntoGame) and kept as the row's new data, so later reads see it.
//     odds-prop-merge-db-acceptance-test.ts proves the SQL merge equals that JS merge on a real Postgres.
export function installOddsSnapshotSqlFake(
  client: unknown,
  rowFor: (sportKey: string, fetchDate: string) => OddsGame[] | null | undefined,
  opts: { delayMs?: number } = {}
): { reads: OddsSqlRead[]; restore: () => void; rowNow: (sportKey: string, fetchDate: string) => OddsGame[] | null } {
  const target = client as { $queryRaw: (...args: unknown[]) => Promise<unknown> };
  const original = target.$queryRaw;
  const reads: OddsSqlRead[] = [];
  const merged = new Map<string, OddsGame[]>();
  const current = (sportKey: string, fetchDate: string) => merged.get(`${sportKey}|${fetchDate}`) ?? rowFor(sportKey, fetchDate) ?? null;
  const pause = () => (opts.delayMs ? new Promise((r) => setTimeout(r, opts.delayMs)) : Promise.resolve());
  target.$queryRaw = async (...args: unknown[]) => {
    const q = args[0] as SqlLike;
    const text = q?.strings ? q.strings.join("?") : (q?.sql ?? "");
    const values = q?.values ?? [];
    if (/\/\* odds-event-summaries \*\//.test(text)) {
      const [sportKey, fetchDate] = values.slice(-2) as [string, string];
      reads.push({ read: "summaries", sportKey, fetchDate });
      const games = current(sportKey, fetchDate);
      if (!games) return [];
      return [
        {
          games: games.map((g) => ({
            id: g.id,
            sportKey: g.sportKey,
            homeTeam: g.homeTeam,
            awayTeam: g.awayTeam,
            commenceTime: g.commenceTime,
            marketKeys: [...new Set(g.bookmakers.flatMap((b) => b.markets.map((m) => m.key)))].sort(),
          })),
        },
      ];
    }
    if (/\/\* odds-event-merge \*\//.test(text)) {
      const [upd, sportKey, fetchDate] = values as [string, string, string];
      const updates = JSON.parse(upd) as Record<string, OddsGame["bookmakers"]>;
      reads.push({ read: "merge", sportKey, fetchDate, updates });
      const games = current(sportKey, fetchDate);
      if (!games) return [];
      const { mergePropBookmakersIntoGame } = await import("../nfl-prop-odds");
      merged.set(`${sportKey}|${fetchDate}`, games.map((g) => (updates[g.id] ? mergePropBookmakersIntoGame(g, updates[g.id]!) : g)));
      return [{ id: `snap-${sportKey}` }];
    }
    const kind = /\/\* odds-events:(batch|fallback) \*\//.exec(text)?.[1] as "batch" | "fallback" | undefined;
    if (kind) {
      const [sportKey, fetchDate, ids] = values as [string, string, string[]];
      reads.push({ read: "events", kind, sportKey, fetchDate, ids: [...ids] });
      await pause();
      const rows: { ord: number; game: OddsGame }[] = [];
      (current(sportKey, fetchDate) ?? []).forEach((g, i) => {
        if (ids.includes(g.id)) rows.push({ ord: i + 1, game: JSON.parse(JSON.stringify(g)) });
      });
      return rows;
    }
    if (/AS games\s+FROM odds_snapshots s\b/.test(text)) {
      const [sportKey, fetchDate] = values.slice(-2) as [string, string];
      reads.push({ read: "projection", sportKey, fetchDate });
      await pause();
      const games = current(sportKey, fetchDate);
      if (!games) return [];
      return [
        {
          games: games.map((g) => ({
            ...g,
            bookmakers: g.bookmakers.map((b) => ({ ...b, markets: b.markets.filter((m) => BOARD_MARKETS.has(m.key)) })),
          })),
        },
      ];
    }
    return original.apply(client, args);
  };
  return { reads, restore: () => void (target.$queryRaw = original), rowNow: current };
}

// Per-sport counts of each read, for "at most one per sport" checks.
export function countOddsSqlReads(reads: OddsSqlRead[]): { projection: Record<string, number>; batch: Record<string, number>; fallback: Record<string, number> } {
  const out = { projection: {} as Record<string, number>, batch: {} as Record<string, number>, fallback: {} as Record<string, number> };
  for (const r of reads) {
    if (r.read !== "projection" && r.read !== "events") continue;
    const bucket = r.read === "projection" ? out.projection : out[r.kind];
    bucket[r.sportKey] = (bucket[r.sportKey] ?? 0) + 1;
  }
  return out;
}
