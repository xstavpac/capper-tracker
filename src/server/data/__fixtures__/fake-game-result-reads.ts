// A stand-in for prisma.gameResult.findMany over an in-memory table, for the
// grading tests: it applies the `where` the code sends (sportKey, gameDate
// bounds, OR'd gameDate windows, id IN) and returns only the `select`ed
// columns, the way Postgres would - so a test proves which rows and columns a
// read asks for, not just that a read happened. A where key it doesn't know
// throws, so a new filter can't be silently ignored. Every call is logged.
type Row = Record<string, unknown> & { id?: string; gameDate?: Date; sportKey?: string; createdAt?: Date; externalId?: string };
type DateBound = { gte?: Date; gt?: Date; lte?: Date; lt?: Date };
type Where = {
  sportKey?: string;
  gameDate?: DateBound;
  OR?: { gameDate: DateBound }[];
  id?: { in: string[] };
  createdAt?: DateBound;
  externalId?: { in: string[] };
};
export type GameResultRead = { where: Where; select?: Record<string, true> };

function inBound(d: Date | undefined, b: DateBound): boolean {
  if (!d) return false;
  const t = d.getTime();
  return (
    (b.gte === undefined || t >= b.gte.getTime()) &&
    (b.gt === undefined || t > b.gt.getTime()) &&
    (b.lte === undefined || t <= b.lte.getTime()) &&
    (b.lt === undefined || t < b.lt.getTime())
  );
}

export function matchesWhere(row: Row, where: Where): boolean {
  for (const key of Object.keys(where)) {
    if (!["sportKey", "gameDate", "OR", "id", "createdAt", "externalId"].includes(key)) throw new Error("fake gameResult.findMany: unsupported where key " + key);
  }
  if (where.sportKey !== undefined && row.sportKey !== undefined && row.sportKey !== where.sportKey) return false;
  if (where.gameDate && !inBound(row.gameDate, where.gameDate)) return false;
  if (where.OR && !where.OR.some((w) => inBound(row.gameDate, w.gameDate))) return false;
  if (where.id && !where.id.in.includes(row.id as string)) return false;
  if (where.createdAt && !inBound(row.createdAt, where.createdAt)) return false;
  if (where.externalId && !where.externalId.in.includes(row.externalId as string)) return false;
  return true;
}

export function fakeGameResultFindMany(table: () => Row[], log: GameResultRead[] = []) {
  return async (args: GameResultRead) => {
    log.push(args);
    const hits = table().filter((r) => matchesWhere(r, args.where));
    if (!args.select) return hits.map((r) => ({ ...r }));
    return hits.map((r) => Object.fromEntries(Object.keys(args.select!).map((k) => [k, r[k] ?? null])));
  };
}
