// Team recognition for teams the hand-kept lists in parse-catalog.ts don't
// carry: every FCS school on the NCAAF score feed, read from the feed, and every
// Division I basketball school, read from a generated static list
// (college-teams.ts, which sets `listed`). Pure and sync (no network, no DB): the
// server builds the FeedTeam list and parseCatalog consults it, one sport at a
// time (see feedTeamNicknames there).
//
// A team is matched by its full feed name ("Montana State Bobcats"), its
// school ("Montana State"), the feed's short form ("Montana St"), or its
// mascot when no other team in the feed shares it. The exact school always
// wins over a near-match:
//   - the longest match wins, so "Idaho State" is the Bengals, never Idaho;
//   - a school / short-form / mascot match must stand alone - the words next
//     to it have to be bet or matchup words - so "Idaho State" with only Idaho
//     in the feed matches nothing rather than Idaho.
// Nothing here guesses: no match, or a tie, returns no hit.

export type FeedTeam = {
  // Sport LABEL as parse-catalog / LIVE_SPORTS use it ("NCAAF").
  sport: string;
  // Full display name exactly as the feed spells it ("Montana State Bobcats").
  name: string;
  // The school part of that name ("Montana State").
  location: string;
  // The feed's short form, when it differs from the school ("Montana St").
  shortName?: string;
  // Set only when no other team in the same feed has this mascot.
  mascot?: string;
  // Other spellings a capper types for this school ("zags"). Static lists only.
  aliases?: string[];
  // From a static list, not a feed: every school of the sport is here whether
  // or not it plays, so a mascot two of them share says nothing. Never asked
  // about a bare mascot (findSharedMascotTeams).
  listed?: boolean;
};

export type FeedTeamHit = {
  team: FeedTeam;
  start: number;
  end: number;
  via: "name" | "location" | "short" | "mascot";
};

type FeedGame = {
  homeTeam: string;
  awayTeam: string;
  homeLocation?: string;
  awayLocation?: string;
  homeShortName?: string;
  awayShortName?: string;
};

const MIN_MASCOT_LENGTH = 4;

// The part of a team's feed name after its school ("Bobcats").
function mascotOf(t: FeedTeam): string {
  return t.name.slice(t.location.length).trim();
}

// Every distinct team in a feed's games. A team with no school split (the feed
// didn't send one) is skipped - there is nothing safe to derive a key from.
export function buildFeedTeams(sport: string, games: FeedGame[]): FeedTeam[] {
  const byName = new Map<string, FeedTeam>();
  for (const g of games) {
    const sides: [string, string | undefined, string | undefined][] = [
      [g.homeTeam, g.homeLocation, g.homeShortName],
      [g.awayTeam, g.awayLocation, g.awayShortName],
    ];
    for (const [name, location, shortName] of sides) {
      if (!name || !location || byName.has(name) || !name.startsWith(location)) continue;
      byName.set(name, {
        sport,
        name,
        location,
        ...(shortName && shortName !== location ? { shortName } : {}),
      });
    }
  }

  const teams = [...byName.values()];
  const mascotCount = new Map<string, number>();
  for (const t of teams) {
    const key = fold(mascotOf(t));
    mascotCount.set(key, (mascotCount.get(key) ?? 0) + 1);
  }
  return teams.map((t) => {
    const mascot = mascotOf(t);
    return mascot.length >= MIN_MASCOT_LENGTH && mascotCount.get(fold(mascot)) === 1 ? { ...t, mascot } : t;
  });
}

// Lowercase with diacritics folded ("San José" -> "san jose"). Length is
// unchanged for precomposed input, so match offsets line up with the same
// offsets in text.toLowerCase().
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// "State" also matches "St" / "St.", a trailing period is optional, and an
// apostrophe may be left out ("Hawai'i" / "Hawaii"). The words of a key may be
// joined by a space, a hyphen or nothing, however the key itself writes them:
// "UT Martin" reads "UT-Martin", "Arkansas-Pine Bluff" reads "Arkansas Pine
// Bluff", "Tennessee Martin" reads "Tennessee-Martin".
function keyRegex(key: string): RegExp {
  const parts = fold(key)
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((word, i) => {
      if (word === "state" && i > 0) return "(?:state|st\\.?)";
      const bare = word.replace(/\.$/, "");
      const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['\u2019]/g, "['\u2019]?");
      return word.endsWith(".") || bare === "st" ? escaped + "\\.?" : escaped;
    });
  return new RegExp("(?<![\\w&])" + parts.join("\\s*-?\\s*") + "(?![\\w&])");
}

// A static list runs every key of every school on every line, so the compiled
// patterns are kept.
const KEY_REGEX_CACHE = new Map<string, RegExp>();
function cachedKeyRegex(key: string): RegExp {
  let re = KEY_REGEX_CACHE.get(key);
  if (!re) {
    re = keyRegex(key);
    KEY_REGEX_CACHE.set(key, re);
  }
  return re;
}

// Words allowed directly before / after a school, short form or mascot.
// Anything else alphabetic there means a longer name we only part-matched
// ("Idaho State", "Charleston Southern", "Montana Tech").
const BEFORE_OK = /^(vs|v|at|and|of|the|on|take|taking|play|lean|bet|pod|lock|max|ncaaf|ncaab|cfb|cbb|fcs|college|football|basketball|university|u|units?)$/;
const AFTER_OK =
  /^(ml|moneyline|money|line|pk|pick|pickem|tt|ats|vs|v|at|and|over|under|o|u|[ou]\d[\d.]*|spread|spreads|total|totals|first|second|half|reg|alt|team|to|win|wins|university|college|univ|plus|minus|game|fg|full|q[1-4]|[1-4]q|h[12]|[12]h|fh|sh|quarter|pts|points)$/;

function standsAlone(folded: string, start: number, end: number): boolean {
  const before = folded.slice(0, start).match(/([a-z][\w&'.-]*)\s+$/)?.[1];
  if (before && !BEFORE_OK.test(before.replace(/\.$/, ""))) return false;
  const after = folded.slice(end).match(/^\s+([a-z][\w&'-]*)/)?.[1];
  if (after && !AFTER_OK.test(after)) return false;
  return true;
}

// A word joined to a match by a hyphen ("Tennessee-Martin", "Duke-UNC"), or none
// when the joined word is a bet word ("Duke-ML"). A hyphen is never taken as a
// matchup separator on its own: such a match stands only when the joined word is
// itself a team (findFeedTeamHits, below).
type Span = { start: number; end: number };
function hyphenNeighbors(folded: string, start: number, end: number): Span[] {
  const out: Span[] = [];
  const after = /^\s*-\s*([a-z][\w&'.]*)/.exec(folded.slice(end));
  if (after && !AFTER_OK.test(after[1].replace(/\.$/, ""))) {
    const at = end + after[0].length - after[1].length;
    out.push({ start: at, end: at + after[1].length });
  }
  const before = /([a-z][\w&'.]*)\s*-\s*$/.exec(folded.slice(0, start));
  if (before && !BEFORE_OK.test(before[1].replace(/\.$/, ""))) out.push({ start: before.index, end: before.index + before[1].length });
  return out;
}

// A bare mascot that two or more teams in the feed share ("Bobcats": Montana
// State and Ohio) - the one mascot buildFeedTeams gives to neither, so
// findFeedTeamHits never matches it. Returns every team sharing it, in feed
// order, for the caller to ask which was meant. Same stand-alone rule as any
// other mascot match; text naming two different shared mascots returns null.
export function findSharedMascotTeams(text: string, teams: FeedTeam[]): { mascot: string; teams: FeedTeam[] } | null {
  const folded = fold(text);
  const groups = new Map<string, FeedTeam[]>();
  for (const t of teams) {
    if (t.mascot || t.listed) continue;
    const mascot = mascotOf(t);
    if (mascot.length < MIN_MASCOT_LENGTH) continue;
    const key = t.sport + "|" + fold(mascot);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }

  const matched = [...groups.values()].filter((group) => {
    if (group.length < 2) return false;
    const m = keyRegex(mascotOf(group[0])).exec(folded);
    return m !== null && standsAlone(folded, m.index, m.index + m[0].length);
  });
  return matched.length === 1 ? { mascot: mascotOf(matched[0][0]), teams: matched[0] } : null;
}

// Every feed team named in `text`, in text order. One hit per team (its
// longest matching key); a hit inside another team's longer hit is dropped,
// and so are hits that tie on the same span.
//
// A hit joined by a hyphen to a word that is not a bet word stands only when
// that word lies inside another surviving hit, or inside one of `otherTeamSpans`
// (the caller's hand-kept team phrases): "Duke-UNC" keeps Duke because UNC is a
// team, while "Tennessee-Martin" can never leave Tennessee standing.
export function findFeedTeamHits(text: string, teams: FeedTeam[], otherTeamSpans: Span[] = []): FeedTeamHit[] {
  const folded = fold(text);
  const hits: (FeedTeamHit & { joined: Span[] })[] = [];

  for (const team of teams) {
    // A school's other spellings followed by its own mascot ("Brigham Young Cougars", "UNC Charlotte 49ers") are the
    // full name written another way: matched like the name, but still made to stand alone.
    const ownMascot = mascotOf(team);
    const schoolKeys = [team.shortName, ...(team.aliases ?? [])].filter((k): k is string => !!k);
    const keys: [FeedTeamHit["via"], string | undefined][] = [
      ["name", team.name],
      ["location", team.location],
      ["short", team.shortName],
      ...(team.aliases ?? []).map((alias): [FeedTeamHit["via"], string] => ["short", alias]),
      ...(ownMascot ? schoolKeys.map((k): [FeedTeamHit["via"], string] => ["short", k + " " + ownMascot]) : []),
      ["mascot", team.mascot],
    ];
    // The team's longest standing match: "UT-Chattanooga" is the alias "ut chattanooga", not the location
    // "Chattanooga" with an unexplained word hyphened in front of it.
    let best: (FeedTeamHit & { joined: Span[] }) | null = null;
    for (const [via, key] of keys) {
      if (!key) continue;
      const m = cachedKeyRegex(key).exec(folded);
      if (!m) continue;
      const start = m.index;
      const end = start + m[0].length;
      if (via !== "name" && !standsAlone(folded, start, end)) continue;
      if (!best || end - start > best.end - best.start) best = { team, start, end, via, joined: hyphenNeighbors(folded, start, end) };
    }
    if (best) hits.push(best);
  }

  const longest = hits
    .filter(
      (h) =>
        !hits.some(
          (o) =>
            o !== h &&
            o.start <= h.start &&
            o.end >= h.end &&
            // strictly longer wins; an exact tie within one sport drops both.
            // The same school on two sports' lists is not a tie: it is one
            // school, and which sport it means is decided elsewhere.
            (o.end - o.start > h.end - h.start || (o.start === h.start && o.end === h.end && o.team.sport === h.team.sport))
        )
    );
  const covered = (spans: Span[], w: Span) => spans.some((o) => o.start <= w.start && o.end >= w.end);
  return longest
    .filter((h) => h.joined.every((w) => covered(longest, w) || covered(otherTeamSpans, w)))
    .map(({ joined: _joined, ...hit }): FeedTeamHit => hit)
    .sort((a, b) => a.start - b.start);
}
