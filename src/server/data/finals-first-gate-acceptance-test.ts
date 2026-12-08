// Proof for the finals-first SQL gate on the grading cron's pending-picks read
// (grading.ts finalsFirstSql / matchingFinalSql):
//   1. PAIRS: for thousands of generated (pick, final) pairs - exact names,
//      nickname-only text, accents / punctuation / case, extra and unusual
//      whitespace, doubleheaders, scoreless "finals", games that ended before
//      the pick's stored start, the +-6 h edges, every cross-source team alias -
//      every pair matchGameResult ACCEPTS also passes the SQL gate. This is the
//      drift alarm: a new matching path the gate doesn't know fails here.
//   2. WHITESPACE: the gate splits a team name into words on every character
//      JavaScript's \s does.
//   3. FIXTURE DAY: the same picks graded through the ungated read and through
//      the gated read end with identical statuses and failure rows.
//
// DB-backed. Part 1 and 2 write nothing: CTEs named picks-alias `p` and
// `game_results` stand in for the tables. Part 3 seeds throwaway rows and
// deletes every one by id. Run with:
//   npx tsx src/server/data/finals-first-gate-acceptance-test.ts
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { gradePickPool, matchGameResult, matchingFinalSql, readDueCandidatePicks, readDuePendingPicks } from "@/server/data/grading";
import { CROSS_SOURCE_TEAM_ALIASES } from "@/lib/team-name-match";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const H = 3600000;
const SIX_H = 6 * H;
const DAY = 24 * H;

// ---- Pair generation ----
type Final = { homeTeam: string; awayTeam: string; offsetMs: number; gameNumber: number | null; homeScore: number; awayScore: number };
type Pair = {
  kind: string;
  sportKey: string;
  pick: { homeTeam: string; awayTeam: string; betDetail: string | null; gameNumber: number | null };
  finals: Final[];
};

const TEAMS: Record<string, string[]> = {
  baseball_mlb: ["New York Yankees", "Boston Red Sox", "Chicago White Sox", "Toronto Blue Jays", "St. Louis Cardinals", "Athletics"],
  icehockey_nhl: ["Montréal Canadiens", "Toronto Maple Leafs", "St Louis Blues", "Utah Mammoth", "Vegas Golden Knights"],
  basketball_nba: ["Portland Trail Blazers", "LA Clippers", "Brooklyn Nets", "Charlotte Hornets", "Philadelphia 76ers"],
  americanfootball_nfl: ["Kansas City Chiefs", "Buffalo Bills", "San Francisco 49ers", "New York Giants"],
  americanfootball_ncaaf: ["Alabama Crimson Tide", "LSU Tigers", "Louisiana Tech Bulldogs", "San José State Spartans", "Hawai'i Rainbow Warriors", "Texas A&M Aggies", "Miami (OH) RedHawks"],
  basketball_ncaab: ["Mississippi State Bulldogs", "Jackson State Tigers", "Saint Mary's Gaels", "Ohio State Buckeyes"],
};

const OFFSETS = [0, H, -H, -3 * H, -5 * H, 5 * H, SIX_H, -SIX_H, SIX_H - 1, -(SIX_H - 1), SIX_H + 1, -(SIX_H + 1), 7 * H, -7 * H, 2 * DAY];

// Spellings of one team name: what a pick or a feed row might carry.
const NBSP = String.fromCharCode(0xa0);
const IDEOGRAPHIC = String.fromCharCode(0x3000);
const words = (n: string) => n.trim().split(/\s+/);
const SPELLINGS: [string, (n: string) => string][] = [
  ["same", (n) => n],
  ["upper", (n) => n.toUpperCase()],
  ["lower", (n) => n.toLowerCase()],
  ["padded", (n) => "  " + words(n).join("   ") + "  "],
  ["tabbed", (n) => words(n).join("\t") + "\n"],
  ["nbsp", (n) => words(n).join(NBSP) + NBSP],
  ["ideographic space", (n) => words(n).join(IDEOGRAPHIC)],
  ["accents stripped", (n) => n.normalize("NFD").replace(/\p{M}/gu, "")],
  ["accent added", (n) => n.replace("e", "é")],
  ["punctuation stripped", (n) => n.replace(/[.'&()-]/g, "")],
  ["punctuation added", (n) => n + "."],
  ["nickname only", (n) => words(n).at(-1)!],
  ["city only", (n) => words(n).slice(0, -1).join(" ") || n],
  ["first word only", (n) => words(n)[0]],
  ["state -> st", (n) => n.replace(/\bState\b/, "St")],
  ["initials", (n) => words(n).map((w) => w[0]).join("")],
  ["flush", (n) => words(n).join("")],
];

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatePairs(): Pair[] {
  const rand = mulberry32(20261208);
  const pickOne = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
  const final = (home: string, away: string, over: Partial<Final> = {}): Final => ({
    homeTeam: home,
    awayTeam: away,
    offsetMs: 0,
    gameNumber: null,
    homeScore: 5,
    awayScore: 3,
    ...over,
  });
  const pairs: Pair[] = [];
  const add = (kind: string, sportKey: string, pick: Partial<Pair["pick"]> & { homeTeam: string; awayTeam: string }, ...finals: Final[]) =>
    pairs.push({ kind, sportKey, pick: { betDetail: null, gameNumber: null, ...pick }, finals });

  for (const [sportKey, teams] of Object.entries(TEAMS)) {
    for (let i = 0; i < teams.length; i++) {
      const home = teams[i];
      const away = teams[(i + 1) % teams.length];
      // Exact names at every offset, including both +-6 h edges and games that ended before the stored start.
      for (const offsetMs of OFFSETS) add("offset", sportKey, { homeTeam: home, awayTeam: away }, final(home, away, { offsetMs }));
      // Every spelling, on the pick's side and on the final's side, same and flipped orientation.
      for (const [name, spell] of SPELLINGS) {
        add("pick " + name, sportKey, { homeTeam: spell(home), awayTeam: spell(away), betDetail: spell(home) + " ML" }, final(home, away));
        add("final " + name, sportKey, { homeTeam: home, awayTeam: away, betDetail: home + " ML" }, final(spell(home), spell(away)));
        add("flipped " + name, sportKey, { homeTeam: spell(away), awayTeam: spell(home) }, final(home, away));
        // The teams named only in the bet text.
        add("text " + name, sportKey, { homeTeam: "TBD", awayTeam: "TBD", betDetail: spell(home) + " vs " + spell(away) + " over 8.5" }, final(home, away));
      }
      add("one team only", sportKey, { homeTeam: home, awayTeam: "TBD", betDetail: home + " ML" }, final(home, away));
      add("other game", sportKey, { homeTeam: home, awayTeam: away }, final(teams[(i + 2) % teams.length], teams[(i + 3) % teams.length]));
      // Postponed game written as a 0-0 "final".
      add("scoreless", sportKey, { homeTeam: home, awayTeam: away }, final(home, away, { homeScore: 0, awayScore: 0 }));
      // Doubleheaders: two finals close together, a pick for either leg or neither.
      for (const gameNumber of [1, 2, null]) {
        add("doubleheader", sportKey, { homeTeam: home, awayTeam: away, gameNumber }, final(home, away, { gameNumber: 1, offsetMs: -2 * H }), final(home, away, { gameNumber: 2, offsetMs: 2 * H }));
      }
    }
  }
  // Every cross-source alias, each way round.
  for (const [sportKey, rows] of Object.entries(CROSS_SOURCE_TEAM_ALIASES)) {
    const opponent = TEAMS[sportKey]?.[0] ?? "Kansas City Chiefs";
    for (const [a, b] of rows) {
      add("alias", sportKey, { homeTeam: a, awayTeam: opponent }, final(b, opponent));
      add("alias", sportKey, { homeTeam: opponent, awayTeam: b }, final(opponent, a));
    }
  }
  // Random combinations of all of the above.
  for (let n = 0; n < 4000; n++) {
    const sportKey = pickOne(Object.keys(TEAMS));
    const teams = TEAMS[sportKey];
    const home = pickOne(teams);
    const away = pickOne(teams.filter((t) => t !== home));
    const spell = () => pickOne(SPELLINGS)[1];
    const flip = rand() < 0.25;
    add(
      "random",
      sportKey,
      {
        homeTeam: spell()(flip ? away : home),
        awayTeam: spell()(flip ? home : away),
        betDetail: rand() < 0.3 ? null : spell()(rand() < 0.5 ? home : away) + (rand() < 0.5 ? " ML" : " -1.5"),
        gameNumber: rand() < 0.2 ? 1 : null,
      },
      final(spell()(home), spell()(away), {
        offsetMs: rand() < 0.5 ? pickOne(OFFSETS) : Math.round((rand() * 16 - 8) * H),
        gameNumber: rand() < 0.2 ? (rand() < 0.5 ? 1 : 2) : null,
      })
    );
  }
  return pairs;
}

// Which pairs the SQL gate passes. Each pair's times sit 10 days from the next,
// so a pick can only ever see its own finals.
const BASE = Date.UTC(2000, 0, 1);
const gameTimeOf = (i: number) => BASE + i * 10 * DAY;

async function gatePasses(sportKey: string, pairs: Pair[], indexes: number[]): Promise<Set<number>> {
  const picks = indexes.map((i) => ({ i, gameTime: new Date(gameTimeOf(i)).toISOString(), ...pairs[i].pick }));
  const finals = indexes.flatMap((i) =>
    pairs[i].finals.map((f) => ({ sportKey, gameDate: new Date(gameTimeOf(i) + f.offsetMs).toISOString(), homeTeam: f.homeTeam, awayTeam: f.awayTeam }))
  );
  const rows = await prisma.$queryRaw<{ i: number }[]>(Prisma.sql`
    WITH game_results AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(finals)}::jsonb)
        AS x("sportKey" text, "gameDate" timestamp, "homeTeam" text, "awayTeam" text)
    ), pick_rows AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(picks)}::jsonb)
        AS x(i int, "gameTime" timestamp, "homeTeam" text, "awayTeam" text, "betDetail" text)
    )
    SELECT p.i FROM pick_rows p WHERE ${matchingFinalSql(sportKey)}
  `);
  return new Set(rows.map((r) => r.i));
}

async function pairTest() {
  const pairs = generatePairs();
  const sportKeys = [...new Set(pairs.map((p) => p.sportKey))];
  const passed = new Set<number>();
  for (const sportKey of sportKeys) {
    const indexes = pairs.map((_, i) => i).filter((i) => pairs[i].sportKey === sportKey);
    for (const i of await gatePasses(sportKey, pairs, indexes)) passed.add(i);
  }

  const accepted = pairs.map((p, i) => {
    const gameTime = new Date(gameTimeOf(i));
    const candidates = p.finals.map((f) => ({ ...f, gameDate: new Date(gameTimeOf(i) + f.offsetMs) }));
    return matchGameResult(candidates, { ...p.pick, gameTime }, p.sportKey);
  });

  const missed = pairs.map((p, i) => ({ p, i })).filter(({ i }) => accepted[i] !== null && !passed.has(i));
  expect(
    "every pair the matcher accepts passes the SQL gate",
    missed.slice(0, 5).map(({ p }) => ({ kind: p.kind, sportKey: p.sportKey, pick: p.pick, finals: p.finals })),
    []
  );
  const exact = accepted.filter((m) => m?.matchType === "exact").length;
  const fuzzy = accepted.filter((m) => m?.matchType === "fuzzy").length;
  const rejected = accepted.filter((m) => m === null).length;
  console.log(`pairs: ${pairs.length} (matcher: ${exact} exact, ${fuzzy} fuzzy, ${rejected} rejected); gate passed ${passed.size}`);
  // Not vacuous: both matching paths are exercised, and the gate does filter.
  expect("the pairs exercise both matching paths", [exact > 100, fuzzy > 100], [true, true]);
  expect("the gate filters (it is not simply true)", pairs.length - passed.size > 500, true);
  const offsetPairs = pairs.map((p, i) => ({ p, i })).filter(({ p }) => p.kind === "offset");
  const edge = (ms: number) => offsetPairs.filter(({ p }) => p.finals[0].offsetMs === ms);
  const allAre = (ms: number, want: boolean) => edge(ms).every(({ i }) => (accepted[i] !== null) === want && passed.has(i) === want);
  expect("exactly 6 h away: matched and gated in, both directions", [allAre(SIX_H, true), allAre(-SIX_H, true)], [true, true]);
  expect("6 h + 1 ms away: neither matched nor gated in, both directions", [allAre(SIX_H + 1, false), allAre(-(SIX_H + 1), false)], [true, true]);
}

// ---- Whitespace: SQL splits on exactly what JavaScript's \s does ----
async function whitespaceTest() {
  const spaces: number[] = [];
  for (let c = 1; c <= 0xffff; c++) if (/\s/.test(String.fromCharCode(c))) spaces.push(c);
  // Each pick's text holds only the nicknames, so the gate passes only if the
  // final's name was split at this character (also when it trails the name).
  const pairs: Pair[] = spaces.map((c) => ({
    kind: "space",
    sportKey: "baseball_mlb",
    pick: { homeTeam: "x", awayTeam: "y", betDetail: "yankees sox", gameNumber: null },
    finals: [
      { homeTeam: "New" + String.fromCharCode(c) + "Yankees", awayTeam: "Red" + String.fromCharCode(c) + "Sox" + String.fromCharCode(c), offsetMs: 0, gameNumber: null, homeScore: 1, awayScore: 0 },
    ],
  }));
  const passed = await gatePasses("baseball_mlb", pairs, pairs.map((_, i) => i));
  expect(
    `the gate splits team names on all ${spaces.length} JavaScript whitespace characters`,
    spaces.filter((_, i) => !passed.has(i)).map((c) => c.toString(16)),
    []
  );
}

// ---- Fixture day: identical grades with and without the gate ----
const PREFIX = "__FinalsFirst__";
const id = (n: string) => `${PREFIX}${n}`;
const SPORT_KEY = "baseball_mlb";

async function fixtureDay() {
  const now = new Date();
  const at = (hoursFromNow: number) => new Date(now.getTime() + hoursFromNow * H);
  const userId = id("user");
  const capperId = id("capper");
  // Last words no real or seeded team shares.
  const team = (n: string) => `Ff Club ${n}`;
  const finals = [
    { n: "gr-exact", home: "Ffa", away: "Ffb", when: -4, score: [5, 2], gameNumber: null },
    { n: "gr-fuzzy", home: "Ffc", away: "Ffd", when: -4, score: [1, 6], gameNumber: null },
    // Ended before the pick's stored start.
    { n: "gr-early", home: "Ffe", away: "Fff", when: -1, score: [3, 2], gameNumber: null },
    { n: "gr-dh1", home: "Ffg", away: "Ffh", when: -7, score: [9, 0], gameNumber: 1 },
    { n: "gr-dh2", home: "Ffg", away: "Ffh", when: -3, score: [0, 4], gameNumber: 2 },
    // Postponed, written as 0-0.
    { n: "gr-ppd", home: "Ffi", away: "Ffj", when: -3, score: [0, 0], gameNumber: null },
  ];
  const picks = [
    { n: "exact", home: "Ffa", away: "Ffb", when: -4 },
    // Spelled differently: only the nickname path can match it.
    { n: "fuzzy", home: "Ffc", away: "Ffd", when: -4, homeText: "FF CLUB FFC", awayText: "ff  club  ffd" },
    { n: "early", home: "Ffe", away: "Fff", when: 3 },
    { n: "dh2", home: "Ffg", away: "Ffh", when: -3, gameNumber: 2 },
    { n: "ppd", home: "Ffi", away: "Ffj", when: -3 },
    // Started, no final yet: the one the gate leaves out.
    { n: "waiting", home: "Ffk", away: "Ffl", when: -2 },
    // No final 20 h on: read by the fallback, so its miss is still recorded.
    { n: "stale", home: "Ffm", away: "Ffn", when: -20 },
  ];
  let createdSportId: string | null = null;
  try {
    let sport = await prisma.sport.findUnique({ where: { name: "MLB" } });
    if (!sport) {
      sport = await prisma.sport.create({ data: { name: "MLB" } });
      createdSportId = sport.id;
    }
    await prisma.user.create({ data: { id: userId, supabaseId: id("sb"), email: `${PREFIX}user@example.invalid` } });
    await prisma.capper.create({ data: { id: capperId, userId, name: `${PREFIX} Capper`, source: "OTHER" } });
    await prisma.gameResult.createMany({
      data: finals.map((f) => ({
        id: id(f.n),
        sportKey: SPORT_KEY,
        externalId: id(f.n),
        homeTeam: team(f.home),
        awayTeam: team(f.away),
        homeScore: f.score[0],
        awayScore: f.score[1],
        gameDate: at(f.when),
        gameNumber: f.gameNumber,
      })),
    });
    await prisma.pick.createMany({
      data: picks.map((p) => ({
        id: id(p.n),
        userId,
        capperId,
        sportId: sport!.id,
        homeTeam: p.homeText ?? team(p.home),
        awayTeam: p.awayText ?? team(p.away),
        betType: "MONEYLINE" as const,
        betDetail: `${team(p.home)} ML`,
        pickedSide: "HOME" as const,
        gameNumber: p.gameNumber ?? null,
        odds: -110,
        units: 1,
        status: "PENDING" as const,
        gameTime: at(p.when),
      })),
    });
    const ids = picks.map((p) => id(p.n));
    const mine = Prisma.sql`p."userId" = ${userId}`;
    const short = (x: string) => x.slice(PREFIX.length);

    const gradeThrough = async (finalsFirst: string | undefined) => {
      await prisma.pick.updateMany({ where: { id: { in: ids }, userId }, data: { status: "PENDING", gradedAt: null, gradedViaFuzzyMatch: null } });
      await prisma.pickGradeFailure.deleteMany({ where: { pickId: { in: ids } } });
      const read = await readDueCandidatePicks(mine, now, 501, finalsFirst);
      await gradePickPool(read, SPORT_KEY, "MLB");
      const after = await prisma.pick.findMany({ where: { id: { in: ids }, userId }, select: { id: true, status: true, gradedViaFuzzyMatch: true }, orderBy: { id: "asc" } });
      const misses = await prisma.pickGradeFailure.findMany({ where: { pickId: { in: ids } }, select: { pickId: true, reason: true, gameResultId: true }, orderBy: { pickId: "asc" } });
      return {
        read: read.map((p) => short(p.id)).sort(),
        results: after.map((p) => [short(p.id), p.status, p.gradedViaFuzzyMatch]),
        misses: misses.map((m) => [short(m.pickId), m.reason, m.gameResultId && short(m.gameResultId)]),
      };
    };

    const ungated = await gradeThrough(undefined);
    const gated = await gradeThrough(SPORT_KEY);
    expect("grades are identical with and without the gate", gated.results, ungated.results);
    expect("failure rows are identical with and without the gate", gated.misses, ungated.misses);
    expect("the fixture day grades what it should", gated.results, [
      ["dh2", "LOSS", false],
      ["early", "WIN", false],
      ["exact", "WIN", false],
      ["fuzzy", "LOSS", true],
      ["ppd", "PENDING", null],
      ["stale", "PENDING", null],
      ["waiting", "PENDING", null],
    ]);
    expect("the ungated read takes every due pick", ungated.read, ["dh2", "early", "exact", "fuzzy", "ppd", "stale", "waiting"]);
    expect("the gate leaves out only the pick still waiting for its final", gated.read, ["dh2", "early", "exact", "fuzzy", "ppd", "stale"]);

    // The cron's own sport-wide read, gated and not.
    await prisma.pick.updateMany({ where: { id: { in: ids }, userId }, data: { status: "PENDING" } });
    await prisma.pickGradeFailure.deleteMany({ where: { pickId: { in: ids } } });
    const own = async (finalsFirst?: string) =>
      (await readDuePendingPicks(sport!.id, 500, finalsFirst)).toProcess.filter((p) => p.userId === userId).map((p) => short(p.id)).sort();
    expect("readDuePendingPicks: gated = the same set, sweep = every due pick", [await own(SPORT_KEY), await own()], [gated.read, ungated.read]);
  } finally {
    await prisma.pick.deleteMany({ where: { id: { in: picks.map((p) => id(p.n)) }, userId } });
    await prisma.pickGradeFailure.deleteMany({ where: { pickId: { in: picks.map((p) => id(p.n)) } } });
    await prisma.gameResult.deleteMany({ where: { id: { in: finals.map((f) => id(f.n)) } } });
    await prisma.capper.deleteMany({ where: { id: capperId, userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    if (createdSportId) await prisma.sport.deleteMany({ where: { id: createdSportId } });
  }
}

async function main() {
  await pairTest();
  await whitespaceTest();
  await fixtureDay();
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    await prisma.$disconnect();
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
