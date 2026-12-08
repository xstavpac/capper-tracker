// A capper's name as copied from a social post: "PhillyGodfather ® Sports Bettor" cut off to
// "PhillyGodfather ® Sports...". This takes off what is the page's, not the name's: trademark signs, verified
// badges, @handles, post times and the "..." of a cut-off name. Pure and client-safe.
//
// Words are only ever dropped in ONE place: after a trademark sign, when everything that follows it describes the
// account ("Sports Bettor", "Picks", a cut-off "Handicap"). The sign marks where the brand name ends. Without a
// sign no word is trimmed - "Action Sports" and "Sharp Picks" are whole names.

const DESCRIPTORS = ["sports", "bettor", "bettors", "betting", "bets", "picks", "handicapper", "handicapping", "capper", "analyst", "official", "expert", "tips"];
const MIN_BRAND_LETTERS = 4;

// A cut-off last word counts when it is the start of a descriptor ("Bett", "Handicap").
function isDescriptiveTail(tail: string): boolean {
  const words = tail.toLowerCase().split(/[\s|,&/+-]+/).filter(Boolean);
  if (words.length === 0) return true;
  return words.every((w, i) => DESCRIPTORS.includes(w) || (i === words.length - 1 && w.length >= 2 && DESCRIPTORS.some((d) => d.startsWith(w))));
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
// Post times, only at the end of the line.
const TRAILING_TIME = [
  /\s*[·•|]\s*\d{1,3}\s*(?:s|m|h|d|w|min|mins|hr|hrs)\b(?:\s+ago)?\s*$/i,
  /\s*[·•|]?\s*\b(?:today|yesterday)\s+at\s+\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s*$/i,
  /\s*[·•|]\s*(?:today|yesterday)\s*$/i,
  /\s*[·•|]?\s*\b\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?(?:\s+(?:ET|EST|EDT|CT|PT))?\s*$/i,
  new RegExp(`\\s*[·•|]\\s*${MONTH}\\s+\\d{1,2}(?:,?\\s+\\d{4})?\\s*$`, "i"),
];

export function cleanCapperDisplayName(raw: string): string {
  let name = raw.replace(/\s+/g, " ").trim();

  const mark = /^(.*?)\s*(?:®|™|©|\((?:r|tm)\))\s*(.*)$/i.exec(name);
  if (mark) {
    const [, head, tail] = mark;
    const brandAlone = (head.match(/\p{L}/gu)?.length ?? 0) >= MIN_BRAND_LETTERS && isDescriptiveTail(tail.replace(/(?:\.{2,}|…)\s*$/, ""));
    name = brandAlone ? head : `${head} ${tail}`;
  }

  // Badges and other emoji.
  name = name.replace(/[®™©︎️‍]/g, " ").replace(/[✓✔☑✅]|\p{Extended_Pictographic}/gu, " ").replace(/\s+/g, " ").trim();

  for (let before = ""; before !== name; ) {
    before = name;
    for (const re of TRAILING_TIME) name = name.replace(re, "");
    name = name.replace(/(?:\.{2,}|…)\s*$/, "").replace(/[\s·•|]+$/, "").trim();
  }

  const withoutHandle = name.replace(/(^|\s)@[A-Za-z0-9_.]+/g, " ").replace(/\s+/g, " ").replace(/[\s·•|]+$/, "").trim();
  // A name that is only a handle keeps it, without the "@".
  return withoutHandle || name.replace(/^@/, "");
}
