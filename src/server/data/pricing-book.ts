// Which sportsbooks the import prices from, and in what order. Every import price path (snapshot game lines, alternate
// lines, NFL / NBA / NHL props, NHL period and 3-way markets, team totals) takes the first book in PRICING_BOOKS that
// hangs the pick's exact side and line, else the first book in feed order. The values are Odds API bookmaker keys.
//
// This is NOT the Parlay Generator's book: the generator, Send to FanDuel, live prices, alternate ladders and the swap
// / market-line readers read FanDuel only, on their own requests and keys.
export const PRICING_BOOKS: readonly string[] = ["pinnacle", "fanduel"];

// The books every import pricing request names, in place of a region. The Odds API bills up to 10 named books as one
// region, so this costs what regions=us did. Pinnacle (an EU-region book, never returned for regions=us) plus the 9 US
// books that priced the most picks. Adding an eleventh would double every request's cost.
export const PRICING_REQUEST_BOOKMAKERS: readonly string[] = [
  "pinnacle",
  "fanduel",
  "draftkings",
  "betonlineag",
  "betrivers",
  "williamhill_us",
  "bovada",
  "fanatics",
  "betmgm",
  "lowvig",
];
export const PRICING_BOOKMAKERS_PARAM = "&bookmakers=" + PRICING_REQUEST_BOOKMAKERS.join(",");

// The book whose game lines a stored odds game keeps apart, in `sharpBookmakers` (odds.ts fetchMergedOddsListing):
// import pricing reads it, and every other reader of `bookmakers` shows the US books it always did.
export const SHARP_PRICING_BOOK = "pinnacle";

const rank = (key: string): number => {
  const i = PRICING_BOOKS.indexOf(key);
  return i === -1 ? PRICING_BOOKS.length : i;
};

// `books` in pricing order: PRICING_BOOKS first, the rest as they came (Array.sort is stable).
export function inPricingOrder<T extends { key: string }>(books: readonly T[]): T[] {
  return [...books].sort((a, b) => rank(a.key) - rank(b.key));
}

// Every book of a stored odds game, in pricing order. For price lookups only - never for something a screen shows.
export function pricingBooks<T extends { key: string }>(game: { bookmakers: T[]; sharpBookmakers?: T[] }): T[] {
  return inPricingOrder([...(game.sharpBookmakers ?? []), ...game.bookmakers]);
}

// The row of the first book in PRICING_BOOKS that has one, else of the first book in feed order. `rows` are already cut
// to the pick's exact side and line. `excluded` books are never read.
export function preferredBookRow<T extends { bookOrder: number; bookKey: string }>(rows: readonly T[], excluded: ReadonlySet<string> = new Set()): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (excluded.has(r.bookKey)) continue;
    if (!best || rank(r.bookKey) < rank(best.bookKey) || (rank(r.bookKey) === rank(best.bookKey) && r.bookOrder < best.bookOrder)) best = r;
  }
  return best;
}
