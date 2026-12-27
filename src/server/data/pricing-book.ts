// The one sportsbook the import prices from first, wherever a price path reads books in "preferred book, then feed
// order" (nhl-event-odds.ts, team-total-odds.ts, the NHL 3-way order in nhl-goal-scorer-odds.ts). It is the book the
// Parlay Generator sends to. Changing book is this one line: the value is the Odds API bookmaker key ("fanduel",
// "pinnacle", ...). Game lines from the day's snapshot (odds.ts findMarketPricePoint) and NBA props
// (nba-prop-odds.ts) still read the first book in feed order and do not use it.
export const PRICING_BOOK = "fanduel";

// The preferred book's row when it has one, else the first book in feed order. `excluded` books are never read.
export function preferredBookRow<T extends { bookOrder: number; bookKey: string }>(rows: readonly T[], excluded: ReadonlySet<string> = new Set()): T | null {
  const usable = rows.filter((r) => !excluded.has(r.bookKey));
  const preferred = usable.find((r) => r.bookKey === PRICING_BOOK);
  if (preferred) return preferred;
  let best: T | null = null;
  for (const r of usable) if (!best || r.bookOrder < best.bookOrder) best = r;
  return best;
}
