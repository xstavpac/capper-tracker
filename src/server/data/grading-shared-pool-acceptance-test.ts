// The grade-picks cron's shared candidate pool (grading-run.ts + grading.ts's
// loadCandidatePool / matchAgainstPool):
//
//   1. gradeSportRun reads the pool ONCE for all four passes (pending picks,
//      fuzzy picks, pending legs, fuzzy legs), as +-6 h windows around every
//      item - and reads nothing when the sport has nothing to grade.
//   2. Period-score picks (quarter, hockey period, 3-way REGULATION) get their
//      matched game's linescoreJson loaded by id, in one statement, and grade
//      off it; full-game picks never trigger that read; the fuzzy regrade only
//      loads it for exact matches.
//   3. MLB doubleheaders: both games of a doubleheader are in the pool and each
//      pick grades off its own game (gameNumber), as before.
//   4. Late-night games crossing midnight UTC: windows are absolute time, so a
//      7 pm ET pick's 0:xx UTC final is in, and two picks either side of
//      midnight merge into one window; the 6 h edge is inclusive, like
//      withinDrift.
//   5. Equivalence: for random picks and finals, matching against the new pool
//      returns the same game as matching against the old +-2-day span read,
//      every time.
//   6. The no-match reason counts finals within the pick's 6 h window.
//   7. findMatchingGameResult (pending-picks page) reads the narrow +-6 h pool
//      too, and loads linescoreJson for a period pick.
//
// Pure: prisma methods are swapped for in-memory fakes (the game_results fake
// applies the where/select the code sends). Run with:
//   npx tsx src/server/data/grading-shared-pool-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { GameResult, Leg, Pick } from "@prisma/client";
import { candidatePoolWhere, findMatchingGameResult, gradePickPool, matchGameResult, MAX_GAME_TIME_DRIFT_MS } from "@/server/data/grading";
import { gradeSportRun } from "@/server/data/grading-run";
import { fakeGameResultFindMany, matchesWhere, type GameResultRead } from "@/server/data/__fixtures__/fake-game-result-reads";
import { parseDueRead } from "@/server/data/__fixtures__/fake-due-pick-reads";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const H = 3600000;
const DAY = 24 * H;

const originals: Record<string, unknown> = {};
function patch(path: string, fn: unknown) {
  const [model, method] = path.includes(".") ? path.split(".") : [null, path];
  const target = (model ? (prisma as unknown as Record<string, Record<string, unknown>>)[model] : prisma) as Record<string, unknown>;
  originals[path] ??= target[method];
  target[method] = fn;
}

type Game = Partial<GameResult> & { id: string; sportKey: string; gameDate: Date; homeTeam: string; awayTeam: string };
const game = (id: string, sportKey: string, iso: string, home: string, away: string, over: Partial<GameResult> = {}): Game => ({
  id,
  sportKey,
  externalId: "ext-" + id,
  createdAt: new Date(iso),
  gameDate: new Date(iso),
  homeTeam: home,
  awayTeam: away,
  homeScore: 0,
  awayScore: 0,
  firstFiveHomeScore: null,
  firstFiveAwayScore: null,
  firstInningHomeScore: null,
  firstInningAwayScore: null,
  linescoreJson: null,
  gameNumber: null,
  ...over,
});

const pick = (id: string, iso: string, home: string, away: string, over: Partial<Pick> = {}): Pick =>
  ({
    id,
    userId: "u-" + id,
    status: "PENDING",
    betType: "MONEYLINE",
    period: "FULL_GAME",
    betDetail: null,
    line: null,
    homeTeam: home,
    awayTeam: away,
    gameTime: new Date(iso),
    pickedSide: "HOME",
    gameNumber: null,
    propMarket: null,
    playerName: null,
    gradedViaFuzzyMatch: null,
    ...over,
  }) as unknown as Pick;

const leg = (id: string, iso: string, home: string, away: string, over: Partial<Leg> = {}): Leg =>
  ({
    id,
    parlayBetId: "pb-" + id,
    legIndex: 0,
    sportId: "s1",
    status: "PENDING",
    betType: "MONEYLINE",
    period: "FULL_GAME",
    betDetail: null,
    line: null,
    homeTeam: home,
    awayTeam: away,
    gameTime: new Date(iso),
    pickedSide: "HOME",
    gameNumber: null,
    gradedViaFuzzyMatch: null,
    ...over,
  }) as unknown as Leg;

// Captures every write the passes make; the grade-failure SQL goes to `raw`.
function stubWrites() {
  const pickWrites: { id: string; data: Record<string, unknown> }[] = [];
  const legWrites: { id: string; data: Record<string, unknown> }[] = [];
  const raw: { strings: readonly string[]; values: unknown[] }[] = [];
  patch("pick.updateMany", async (a: { where: { id: string }; data: Record<string, unknown> }) => {
    pickWrites.push({ id: a.where.id, data: a.data });
    return { count: 1 };
  });
  patch("leg.updateMany", async (a: { where: { id: string }; data: Record<string, unknown> }) => {
    legWrites.push({ id: a.where.id, data: a.data });
    return { count: 1 };
  });
  patch("parlayBet.findUnique", async () => ({ status: "PENDING" }));
  patch("parlayBet.updateMany", async () => ({ count: 1 }));
  patch("$executeRaw", async (sql: { strings: readonly string[]; values: unknown[] }) => {
    raw.push(sql);
    return 0;
  });
  return { pickWrites, legWrites, raw };
}

async function main() {
  patch("sport.findUnique", async () => ({ id: "s1" }));

  // ---- 1. One pool read per sport-run, shared by all four passes ----
  {
    const NBA = "basketball_nba";
    const table = [
      game("g-pend", NBA, "2026-11-28T00:30:00Z", "Boston Celtics", "Miami Heat", { homeScore: 110, awayScore: 100 }),
      game("g-fuzzy", NBA, "2026-11-25T01:00:00Z", "Denver Nuggets", "Utah Jazz", { homeScore: 120, awayScore: 99 }),
      game("g-leg", NBA, "2026-11-27T00:00:00Z", "Phoenix Suns", "Dallas Mavericks", { homeScore: 101, awayScore: 104 }),
      game("g-fleg", NBA, "2026-11-22T02:00:00Z", "Golden State Warriors", "Sacramento Kings", { homeScore: 90, awayScore: 95 }),
      // Outside every item's +-6 h window: the old per-pass span reads pulled
      // these in (e.g. the day between two picks); the shared pool must not.
      game("g-between", NBA, "2026-11-26T00:00:00Z", "Chicago Bulls", "Detroit Pistons"),
      game("g-far", NBA, "2026-11-20T00:00:00Z", "Boston Celtics", "Miami Heat"),
    ];
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table, reads));
    const pendingPick = pick("p-pend", "2026-11-28T00:30:00Z", "Boston Celtics", "Miami Heat");
    const fuzzyPick = pick("p-fuzzy", "2026-11-25T01:00:00Z", "Denver Nuggets", "Utah Jazz", { status: "LOSS", gradedViaFuzzyMatch: true });
    const pendingLeg = leg("l-pend", "2026-11-27T00:00:00Z", "Phoenix Suns", "Dallas Mavericks");
    const fuzzyLeg = leg("l-fuzzy", "2026-11-22T02:00:00Z", "Golden State Warriors", "Sacramento Kings", { status: "WIN", gradedViaFuzzyMatch: true });
    patch("pick.findMany", async ({ take }: { take: number }) => [fuzzyPick].slice(0, take));
    // The due-pending read (SQL): this pick, whatever the clock says.
    patch("$queryRaw", async (sql: Parameters<typeof parseDueRead>[0]) => {
      const q = parseDueRead(sql);
      return q.kind === "count" ? [{ n: 1 }] : [pendingPick].slice(0, q.limit);
    });
    patch("sentParlayLeg.findMany", async () => []);
    patch("leg.findMany", async ({ where, take }: { where: { status?: unknown; gradedViaFuzzyMatch?: boolean; parlayBetId?: string }; take?: number }) => {
      if (where.parlayBetId) return [{ status: "WIN" }];
      return (where.gradedViaFuzzyMatch ? [fuzzyLeg] : [pendingLeg]).slice(0, take ?? 99);
    });
    const { pickWrites, legWrites } = stubWrites();

    const run = await gradeSportRun(NBA, "NBA");
    expect("one game_results read for the whole sport-run (full-game items: no linescore read)", reads.length, 1);
    expect(
      "its windows: +-6 h around each of the four items, oldest first",
      (reads[0].where.OR ?? []).map((w) => [new Date(w.gameDate.gte!).toISOString(), new Date(w.gameDate.lte!).toISOString()]),
      [
        ["2026-11-21T20:00:00.000Z", "2026-11-22T08:00:00.000Z"],
        ["2026-11-24T19:00:00.000Z", "2026-11-25T07:00:00.000Z"],
        ["2026-11-26T18:00:00.000Z", "2026-11-27T06:00:00.000Z"],
        ["2026-11-27T18:30:00.000Z", "2026-11-28T06:30:00.000Z"],
      ]
    );
    const pooled = table.filter((g) => matchesWhere(g, reads[0].where)).map((g) => g.id);
    expect("rows between and outside the items' windows are not read", pooled, ["g-pend", "g-fuzzy", "g-leg", "g-fleg"]);
    expect("pending pick graded off its game", pickWrites.find((w) => w.id === "p-pend")?.data.status, "WIN");
    expect("fuzzy pick re-graded off an exact match (LOSS -> WIN)", pickWrites.find((w) => w.id === "p-fuzzy")?.data, { status: "WIN", gradedViaFuzzyMatch: false });
    expect("pending leg graded off its game", legWrites.find((w) => w.id === "l-pend")?.data.status, "LOSS");
    expect("fuzzy leg re-graded off an exact match (WIN -> LOSS)", legWrites.find((w) => w.id === "l-fuzzy")?.data, { status: "LOSS", gradedViaFuzzyMatch: false });
    expect(
      "result counts keep the route's shape",
      [run.grading.graded, run.grading.remaining, run.regrading.upgraded, run.legGrading.graded, run.legRegrading.upgraded],
      [1, 0, 1, 1, 1]
    );

    // Nothing to grade in a sport: no game_results read at all.
    reads.length = 0;
    patch("pick.findMany", async () => []);
    patch("$queryRaw", async () => []);
    patch("sentParlayLeg.findMany", async () => []);
    patch("leg.findMany", async () => []);
    const idle = await gradeSportRun(NBA, "NBA");
    expect("a sport with nothing to grade reads no game_results", [reads.length, idle.grading.graded, idle.regrading.checked], [0, 0, 0]);
  }

  // ---- 2. Period-score picks load linescoreJson by id; full-game ones don't ----
  {
    const NBA = "basketball_nba";
    const NHL = "icehockey_nhl";
    const table = [
      game("q-game", NBA, "2026-11-28T00:30:00Z", "Boston Celtics", "Miami Heat", {
        homeScore: 110,
        awayScore: 100,
        linescoreJson: [{ home: 30, away: 20 }, { home: 25, away: 30 }, { home: 30, away: 25 }, { home: 25, away: 25 }] as never,
      }),
      game("fg-game", NBA, "2026-11-28T01:00:00Z", "Denver Nuggets", "Utah Jazz", { homeScore: 120, awayScore: 99, linescoreJson: [{ home: 1, away: 1 }] as never }),
      game("p1-game", NHL, "2026-11-28T00:00:00Z", "Boston Bruins", "Toronto Maple Leafs", {
        homeScore: 3,
        awayScore: 3,
        linescoreJson: [{ home: 1, away: 0 }, { home: 1, away: 2 }, { home: 1, away: 1 }, { home: 0, away: 0 }] as never,
      }),
    ];
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table, reads));
    const { pickWrites } = stubWrites();

    const q2 = pick("q2", "2026-11-28T00:30:00Z", "Boston Celtics", "Miami Heat", { betType: "SPREAD", period: "SECOND_QUARTER", betDetail: "Celtics +5.5 2Q", line: 5.5 });
    const fg = pick("fg", "2026-11-28T01:00:00Z", "Denver Nuggets", "Utah Jazz");
    await gradePickPool([q2, fg], NBA, "NBA");
    expect("NBA: pool read + ONE by-id linescore read (for the 2nd-quarter pick's game only)", reads.map((r) => r.where.id?.in ?? "pool"), ["pool", ["q-game"]]);
    expect("the by-id read selects only id + linescoreJson", reads[1].select, { id: true, linescoreJson: true });
    expect("Celtics +5.5 2Q (lost the quarter 25-30, inside 5.5) grades WIN off the loaded linescore", pickWrites.find((w) => w.id === "q2")?.data.status, "WIN");
    expect("the full-game pick grades as before", pickWrites.find((w) => w.id === "fg")?.data.status, "WIN");

    reads.length = 0;
    pickWrites.length = 0;
    const p1 = pick("p1", "2026-11-28T00:00:00Z", "Boston Bruins", "Toronto Maple Leafs", { betType: "MONEYLINE", period: "FIRST_PERIOD", betDetail: "Bruins ML 1P" });
    const reg = pick("reg", "2026-11-28T00:00:00Z", "Boston Bruins", "Toronto Maple Leafs", { betType: "MONEYLINE", period: "REGULATION", betDetail: "Draw (regulation)", pickedSide: "DRAW" as never });
    await gradePickPool([p1, reg], NHL, "NHL");
    expect("NHL: one by-id read for the shared game of two period picks", reads.map((r) => r.where.id?.in ?? "pool"), ["pool", ["p1-game"]]);
    expect("1st-period ML (1-0) grades WIN off the loaded linescore", pickWrites.find((w) => w.id === "p1")?.data.status, "WIN");
    expect("3-way regulation draw (3-3 after three periods) grades WIN off the loaded linescore", pickWrites.find((w) => w.id === "reg")?.data.status, "WIN");

    // Without the by-id read the period picks would have no score: prove the
    // pool row itself never carried the blob.
    expect("the pool read itself has no linescoreJson column", "linescoreJson" in (reads[0].select ?? {}), false);
  }

  // ---- 3. MLB doubleheader ----
  {
    const MLB = "baseball_mlb";
    const table = [
      game("dh-1", MLB, "2026-07-04T17:05:00Z", "New York Yankees", "Boston Red Sox", { gameNumber: 1, homeScore: 2, awayScore: 5 }),
      game("dh-2", MLB, "2026-07-04T21:10:00Z", "New York Yankees", "Boston Red Sox", { gameNumber: 2, homeScore: 7, awayScore: 1 }),
    ];
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table, reads));
    const { pickWrites } = stubWrites();
    const g1 = pick("dh-p1", "2026-07-04T17:05:00Z", "New York Yankees", "Boston Red Sox", { gameNumber: 1 });
    const g2 = pick("dh-p2", "2026-07-04T17:05:00Z", "New York Yankees", "Boston Red Sox", { gameNumber: 2 }); // game 2's pick stored with game 1's time
    const bare = pick("dh-bare", "2026-07-04T21:00:00Z", "New York Yankees", "Boston Red Sox");
    await gradePickPool([g1, g2, bare], MLB, "MLB");
    expect("both doubleheader games are in the one pool read", table.filter((g) => matchesWhere(g, reads[0].where)).map((g) => g.id), ["dh-1", "dh-2"]);
    expect(
      "each leg's pick grades off its own game (gameNumber), a bare pick off the closest one",
      [g1, g2, bare].map((p) => pickWrites.find((w) => w.id === p.id)?.data.status),
      ["LOSS", "WIN", "WIN"]
    );
  }

  // ---- 4. Late-night games crossing midnight UTC; the inclusive 6 h edge ----
  {
    const NFL = "americanfootball_nfl";
    // 8:15 pm ET kickoff = 01:15 UTC the next day; the pick was stored at the
    // 7 pm ET slot the same evening (23:59 UTC) - 1 h 16 m apart, across midnight.
    const snf = game("snf", NFL, "2026-11-30T01:15:00Z", "Green Bay Packers", "Chicago Bears", { homeScore: 24, awayScore: 17 });
    const edgeIn = game("edge-in", NFL, "2026-11-29T18:00:00Z", "Dallas Cowboys", "New York Giants", { homeScore: 10, awayScore: 3 });
    const edgeOut = game("edge-out", NFL, "2026-11-29T05:59:59.999Z", "Dallas Cowboys", "New York Giants", { homeScore: 0, awayScore: 3 });
    const table = [snf, edgeIn, edgeOut];
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table, reads));
    const { pickWrites } = stubWrites();
    const late = pick("late", "2026-11-29T23:59:00Z", "Green Bay Packers", "Chicago Bears");
    // Stored exactly 6 h before edge-in's start; edge-out is 6 h + 1 ms before this pick.
    const edge = pick("edge", "2026-11-29T12:00:00Z", "Dallas Cowboys", "New York Giants");
    await gradePickPool([late, edge], NFL, "NFL");
    expect("the 0:xx UTC final of a pick stored before UTC midnight is pooled and graded", pickWrites.find((w) => w.id === "late")?.data.status, "WIN");
    expect("a final exactly 6 h after the pick's time is in (inclusive, like withinDrift) and grades", pickWrites.find((w) => w.id === "edge")?.data.status, "WIN");
    expect("a final 6 h + 1 ms away is not read at all", table.filter((g) => matchesWhere(g, reads[0].where)).map((g) => g.id).includes("edge-out"), false);

    const w = candidatePoolWhere(NFL, [Date.parse("2026-11-29T21:00:00Z"), Date.parse("2026-11-30T03:00:00Z")]);
    expect(
      "picks either side of UTC midnight, 6 h apart, merge into one window",
      (w?.OR as { gameDate: { gte: Date; lte: Date } }[]).map((x) => [x.gameDate.gte.toISOString(), x.gameDate.lte.toISOString()]),
      [["2026-11-29T15:00:00.000Z", "2026-11-30T09:00:00.000Z"]]
    );
    expect("no times -> no read", candidatePoolWhere(NFL, []), null);
  }

  // ---- 5. Equivalence with the old +-2-day span read, randomized ----
  {
    const SK = "basketball_ncaab";
    const teams = ["Duke Blue Devils", "North Carolina Tar Heels", "Kansas Jayhawks", "Kentucky Wildcats", "Gonzaga Bulldogs", "Butler Bulldogs", "Auburn Tigers", "LSU Tigers"];
    let seed = 20261130;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const base = Date.parse("2026-11-20T00:00:00Z");
    let mismatches = 0;
    let compared = 0;
    let matched = 0;
    for (let trial = 0; trial < 200; trial++) {
      const rows: Game[] = Array.from({ length: 40 }, (_, i) => {
        const h = Math.floor(rnd() * teams.length);
        let a = Math.floor(rnd() * teams.length);
        if (a === h) a = (a + 1) % teams.length;
        return game(`t${trial}-g${i}`, SK, new Date(base + Math.floor(rnd() * 10 * DAY)).toISOString(), teams[h], teams[a], { gameNumber: rnd() < 0.1 ? 2 : null });
      });
      const picks = Array.from({ length: 12 }, (_, i) => {
        const src = rows[Math.floor(rnd() * rows.length)];
        // Stored time drifts up to +-9 h from the real start (some beyond the 6 h tolerance),
        // sometimes the teams reversed, sometimes nickname-only text.
        const t = src.gameDate.getTime() + Math.floor((rnd() * 2 - 1) * 9 * H);
        const reversed = rnd() < 0.2;
        const home = reversed ? src.awayTeam : src.homeTeam;
        const away = reversed ? src.homeTeam : src.awayTeam;
        return {
          gameTime: new Date(t),
          homeTeam: rnd() < 0.2 ? home.split(" ").pop()! : home,
          awayTeam: away,
          betDetail: null as string | null,
          gameNumber: rnd() < 0.1 ? 2 : null,
          id: `t${trial}-p${i}`,
        };
      });
      const times = picks.map((p) => p.gameTime.getTime());
      // Old read: every row from the oldest pick - 2 days to the newest + 2 days.
      const oldPool = rows.filter((r) => r.gameDate.getTime() >= Math.min(...times) - 2 * DAY && r.gameDate.getTime() < Math.max(...times) + 2 * DAY);
      const newPool = rows.filter((r) => matchesWhere(r, candidatePoolWhere(SK, times) as never));
      for (const p of picks) {
        const a = matchGameResult(oldPool, p, SK);
        const b = matchGameResult(newPool, p, SK);
        compared++;
        if (a) matched++;
        if ((a?.game.id ?? null) !== (b?.game.id ?? null) || (a?.matchType ?? null) !== (b?.matchType ?? null)) mismatches++;
      }
    }
    console.log(`equivalence: ${compared} picks compared, ${matched} matched a game under the old read`);
    expect("randomized: the new pool matches the same game (and match type) as the old span read for every pick", mismatches, 0);
    expect("randomized: the comparison exercised real matches", matched > 500, true);
  }

  // ---- 6. No-match reason counts finals within the pick's 6 h window ----
  {
    const NBA = "basketball_nba";
    const table = [
      game("other-1", NBA, "2026-11-10T01:00:00Z", "Chicago Bulls", "Detroit Pistons"),
      game("other-2", NBA, "2026-11-10T03:30:00Z", "Phoenix Suns", "Dallas Mavericks"),
      game("other-far", NBA, "2026-11-11T01:00:00Z", "Orlando Magic", "Atlanta Hawks"),
    ];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table));
    const { raw } = stubWrites();
    await gradePickPool([pick("nm", "2026-11-10T00:30:00Z", "Boston Celtics", "Miami Heat")], NBA, "NBA");
    const reasons = raw.flatMap((r) => (Array.isArray(r.values[1]) ? (r.values[1] as string[]) : []));
    expect("reason names the finals within 6 hours (2 here; the one a day later isn't counted)", reasons, [
      "no final game matched (2 finals for this sport within 6 hours of the pick's game time)",
    ]);
  }

  // ---- 7. findMatchingGameResult: narrow +-6 h read, linescore for a period pick ----
  {
    const NBA = "basketball_nba";
    const table = [
      game("fm", NBA, "2026-11-28T00:30:00Z", "Boston Celtics", "Miami Heat", { linescoreJson: [{ home: 30, away: 20 }] as never }),
      game("fm-far", NBA, "2026-11-29T00:30:00Z", "Boston Celtics", "Miami Heat"),
    ];
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => table, reads));
    const p = { gameTime: new Date("2026-11-28T00:30:00Z"), homeTeam: "Boston Celtics", awayTeam: "Miami Heat", betDetail: null, gameNumber: null };
    const full = await findMatchingGameResult(NBA, { ...p, period: "FULL_GAME" });
    expect("full-game: matched, one narrow read, no JSON column", [full?.game.id, reads.length, "linescoreJson" in (reads[0].select ?? {}), reads[0].select ? "select" : "full row"], ["fm", 1, false, "select"]);
    expect("full-game: the next day's rematch was not read (+-6 h, not +-2 days)", table.filter((g) => matchesWhere(g, reads[0].where)).map((g) => g.id), ["fm"]);
    reads.length = 0;
    const q1 = await findMatchingGameResult(NBA, { ...p, period: "FIRST_QUARTER" });
    expect("period pick: linescoreJson loaded onto the matched game", [q1?.game.linescoreJson, reads.length], [[{ home: 30, away: 20 }], 2]);
    reads.length = 0;
    const noPeriod = await findMatchingGameResult(NBA, p);
    expect("no period given (scripts): treated as full-game, no linescore read", [noPeriod?.game.id, reads.length], ["fm", 1]);
  }

  expect("MAX_GAME_TIME_DRIFT_MS is the 6 h the windows above assume", MAX_GAME_TIME_DRIFT_MS, 6 * H);

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
  if (failures > 0) process.exit(1);
}

main();
