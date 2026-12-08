// Proof for the conditional grading writes (updateMany + PENDING / fuzzy
// predicate) added to gradePickPool / regradeFuzzyPool / gradeAllPendingLegs
// / regradeAllFuzzyMatchedLegs. The bug they fix: update({ where: { id } })
// throws Prisma P2025 if the row was deleted mid-run (the /picks delete
// feature), and that rejection propagates out of Promise.all and 500s the
// whole grading cron with no retry.
//
// Covers: duplicate delivery, deletion race, partial batch failure, and that
// a count-0 leg is excluded from the parent-parlay recompute.
//
// Section 5 covers a separate concern - the fetchCandidatePool egress fix
// (narrowed `select`, the date bound it derives from the actual picks being
// graded, and skipping the query entirely for an empty pool) - via the same
// gameResult.findMany-patching approach.
//
// Pure: the prisma singleton's methods are swapped for spies before each
// call, so no database is touched. Run with:
//   npx tsx src/server/data/grading-idempotency-acceptance-test.ts
// Exits non-zero on any failed assertion.
import { prisma } from "@/lib/prisma";
import {
  gradePickPool,
  regradeFuzzyPool,
  gradeAllPendingPicks,
  gradePendingPicks,
  REGRADE_LOOKBACK_DAYS,
} from "@/server/data/grading";
import { updatePickStatus } from "@/server/data/picks";
import { gradeAllPendingLegs } from "@/server/data/parlay-grading";
import { fakeGameResultFindMany, type GameResultRead } from "@/server/data/__fixtures__/fake-game-result-reads";
import { fakeDuePickReads, type DueRead } from "@/server/data/__fixtures__/fake-due-pick-reads";
import type { Pick, Leg, GameResult } from "@prisma/client";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const SPORT_KEY = "baseball_mlb";
const SPORT_NAME = "MLB";
const T = new Date("2026-06-01T23:00:00Z");

const gameResult = (over: Partial<GameResult> = {}): GameResult =>
  ({
    id: "gr-1",
    sportKey: SPORT_KEY,
    externalId: "ext-1",
    homeTeam: "Yankees",
    awayTeam: "Red Sox",
    homeScore: 5,
    awayScore: 3,
    firstFiveHomeScore: null,
    firstFiveAwayScore: null,
    firstInningHomeScore: null,
    firstInningAwayScore: null,
    gameDate: T,
    ...over,
  }) as unknown as GameResult;

const pendingPick = (id: string, over: Partial<Pick> = {}): Pick =>
  ({
    id,
    userId: "user-" + id,
    status: "PENDING",
    betType: "MONEYLINE",
    period: "FULL_GAME",
    betDetail: null,
    line: null,
    homeTeam: "Yankees",
    awayTeam: "Red Sox",
    gameTime: T,
    pickedSide: "HOME",
    ...over,
  }) as unknown as Pick;

// The span a pool read covers: its earliest window start to its latest window end.
function poolEnvelope(read: GameResultRead): { gte: Date; lt: Date } {
  const ws = read.where.OR ?? [];
  return {
    gte: new Date(Math.min(...ws.map((w) => w.gameDate.gte!.getTime()))),
    lt: new Date(Math.max(...ws.map((w) => w.gameDate.lte!.getTime()))),
  };
}

// Restores prisma methods this suite patches, between cases.
const originals: Record<string, unknown> = {};
// "model.method", or a client method such as "$queryRaw".
function targetOf(path: string): [Record<string, unknown>, string] {
  const [model, method] = path.includes(".") ? path.split(".") : [null, path];
  const client = prisma as unknown as Record<string, Record<string, unknown>>;
  return [model ? client[model] : (client as unknown as Record<string, unknown>), method];
}
function patch(path: string, fn: unknown) {
  const [target, method] = targetOf(path);
  originals[path] ??= target[method];
  target[method] = fn;
}
function restoreAll() {
  for (const path of Object.keys(originals)) {
    const [target, method] = targetOf(path);
    target[method] = originals[path];
  }
}

async function main() {
  // ---- 1. Duplicate delivery: a second pass over the same picks writes nothing ----
  {
    const updateManyCalls: unknown[] = [];
    let nextCount = 1;
    patch("gameResult.findMany", async () => [gameResult()]);
    patch("pick.updateMany", async (args: unknown) => {
      updateManyCalls.push(args);
      return { count: nextCount };
    });

    const first = await gradePickPool([pendingPick("a"), pendingPick("b")], SPORT_KEY, SPORT_NAME);
    expect("first pass grades both", { graded: first.graded, users: first.changedUserIds.size }, { graded: 2, users: 2 });

    nextCount = 0; // now the rows are no longer PENDING
    const second = await gradePickPool([pendingPick("a"), pendingPick("b")], SPORT_KEY, SPORT_NAME);
    expect(
      "second pass grades nothing, adds no changedUserIds",
      { graded: second.graded, users: second.changedUserIds.size, notMatched: second.notMatched },
      { graded: 0, users: 0, notMatched: 0 }
    );
    expect(
      "every write was updateMany gated on status: PENDING",
      (updateManyCalls[0] as { where: Record<string, unknown> }).where,
      { id: "a", status: "PENDING" }
    );
  }

  // ---- 2. Deletion race: updateMany count 0 is a clean no-op, never a throw ----
  {
    patch("gameResult.findMany", async () => [gameResult()]);
    patch("pick.updateMany", async () => ({ count: 0 })); // row deleted between findMany and update

    let threw = false;
    let result: { graded: number; notMatched: number } | null = null;
    try {
      result = await gradePickPool([pendingPick("x"), pendingPick("y")], SPORT_KEY, SPORT_NAME);
    } catch {
      threw = true;
    }
    expect("deleted-mid-run pick does not throw (would be P2025 with update())", threw, false);
    expect("nothing counted as graded", result && result.graded, 0);
  }

  // ---- 3. Partial batch failure: writes are independent, not all-or-nothing ----
  {
    patch("gameResult.findMany", async () => [gameResult()]);
    let calls = 0;
    patch("pick.updateMany", async () => {
      calls += 1;
      if (calls === 2) throw new Error("simulated transient write failure");
      return { count: 1 };
    });

    let threw = false;
    try {
      await gradePickPool([pendingPick("p1"), pendingPick("p2"), pendingPick("p3")], SPORT_KEY, SPORT_NAME);
    } catch {
      threw = true;
    }
    expect("a failed write propagates (so the retry re-queries PENDING)", threw, true);
    expect("the other writes in the batch still executed (no batch transaction)", calls, 3);
  }

  // ---- 3b. regradeFuzzyPool: duplicate delivery upgrades nothing the second time ----
  {
    const graded = (id: string): Pick =>
      pendingPick(id, { status: "LOSS", betDetail: "Yankees ML", pickedSide: null, gradedViaFuzzyMatch: true } as Partial<Pick>);
    patch("gameResult.findMany", async () => [gameResult()]); // exact match -> outcome WIN, != LOSS -> "changed"
    let nextCount = 1;
    patch("pick.updateMany", async () => ({ count: nextCount }));

    const first = await regradeFuzzyPool([graded("r1")], SPORT_KEY, SPORT_NAME);
    expect("first regrade upgrades the fuzzy pick", first.upgraded, 1);

    nextCount = 0; // already upgraded / no longer gradedViaFuzzyMatch
    const second = await regradeFuzzyPool([graded("r1")], SPORT_KEY, SPORT_NAME);
    expect("second regrade upgrades nothing", { upgraded: second.upgraded, users: second.changedUserIds.size }, { upgraded: 0, users: 0 });
  }

  // ---- 4. Parlay recompute: a count-0 leg is excluded from the parent recompute ----
  {
    const legRow = (id: string, parlayBetId: string): Leg =>
      ({
        id,
        parlayBetId,
        legIndex: 0,
        sportId: "s1",
        status: "PENDING",
        betType: "MONEYLINE",
        period: "FULL_GAME",
        betDetail: "Yankees ML",
        line: null,
        homeTeam: "Yankees",
        awayTeam: "Red Sox",
        gameTime: T,
      }) as unknown as Leg;

    patch("sport.findUnique", async () => ({ id: "s1", name: SPORT_NAME }));
    patch("leg.count", async () => 2);
    patch("gameResult.findMany", async () => [gameResult()]);
    patch("leg.findMany", async (args: { where?: Record<string, unknown> }) => {
      // gradeAllPendingLegs' pending-list query vs recomputeParlayBetStatus' per-parlay query
      if (args.where && args.where.status === "PENDING") return [legRow("legA", "P1"), legRow("legB", "P2")];
      return [{ status: "WIN" }, { status: "WIN" }];
    });
    // legA writes (count 1), legB is already graded / gone (count 0)
    patch("leg.updateMany", async (args: { where: { id: string } }) => ({ count: args.where.id === "legA" ? 1 : 0 }));

    const recomputeFindUniqueIds: string[] = [];
    patch("parlayBet.findUnique", async (args: { where: { id: string } }) => {
      recomputeFindUniqueIds.push(args.where.id);
      return { status: "PENDING" };
    });
    const parlayUpdateManyIds: string[] = [];
    patch("parlayBet.updateMany", async (args: { where: { id: string } }) => {
      parlayUpdateManyIds.push(args.where.id);
      return { count: 1 };
    });

    const res = await gradeAllPendingLegs(SPORT_KEY, SPORT_NAME);
    expect("only legA counted as graded (legB matched 0 rows)", res.graded, 1);
    expect("recompute ran for P1 only, never P2", recomputeFindUniqueIds.sort(), ["P1"]);
    expect("parent write (CAS) happened for P1 only", parlayUpdateManyIds.sort(), ["P1"]);
  }

  // ---- 5. Candidate pool egress: narrowed select (no linescoreJson), windows
  // of +-6 h around each pick, skip-when-empty, and linescoreJson loaded by id
  // only for matched games whose pick reads a period score. Exercised through
  // gradePickPool / regradeFuzzyPool, against an in-memory game_results table
  // that applies the where/select the code sends (fake-game-result-reads.ts). ----

  const CANDIDATE_SELECT_SHAPE = {
    // id + createdAt: recorded for a pick the matched final still can't grade
    // (pick_grade_failures - the admin Grading tab's "final N hours ago").
    id: true,
    createdAt: true,
    gameDate: true,
    homeTeam: true,
    awayTeam: true,
    externalId: true,
    homeScore: true,
    awayScore: true,
    firstFiveHomeScore: true,
    firstFiveAwayScore: true,
    firstInningHomeScore: true,
    firstInningAwayScore: true,
    gameNumber: true,
  };

  // 5a. Only the columns matching and grading read are selected - no JSON blob
  // at all (linescoreJson is loaded separately, below), no turnover/ledger/
  // isPreseason fields. gameNumber IS included - matchGameResult requires it to
  // disambiguate two doubleheader legs (see its own comment). A full-game pick
  // makes no linescore read.
  {
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => [gameResult()], reads));
    patch("pick.updateMany", async () => ({ count: 1 }));

    await gradePickPool([pendingPick("sel-a")], SPORT_KEY, SPORT_NAME);

    expect("candidate query selects exactly the columns grading reads (no linescoreJson)", reads[0].select, CANDIDATE_SELECT_SHAPE);
    expect("a full-game pick makes no linescore read (one statement in all)", reads.length, 1);
  }

  // 5b. The read covers +-6 h around each pick's own gameTime - merged windows,
  // inclusive at both ends - never the span from the earliest pick to the
  // latest, and never a hardcoded window.
  {
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => [], reads));
    patch("pick.updateMany", async () => ({ count: 0 }));

    const H = 3600000;
    const earliest = new Date("2026-06-01T00:00:00Z");
    const latest = new Date("2026-06-10T00:00:00Z");
    await gradePickPool(
      [pendingPick("d1", { gameTime: earliest }), pendingPick("d2", { gameTime: latest })],
      SPORT_KEY,
      SPORT_NAME
    );

    const windows = (reads[0].where.OR ?? []).map((w) => [w.gameDate.gte!.getTime(), w.gameDate.lte!.getTime()]);
    expect("one +-6 h window per pick nine days apart (not one 13-day span)", windows, [
      [earliest.getTime() - 6 * H, earliest.getTime() + 6 * H],
      [latest.getTime() - 6 * H, latest.getTime() + 6 * H],
    ]);
    expect("the read is scoped to the sport", reads[0].where.sportKey, SPORT_KEY);
  }

  // 5c. No pending/fuzzy picks -> no GameResult query at all.
  {
    let findManyCalled = false;
    patch("gameResult.findMany", async () => {
      findManyCalled = true;
      return [];
    });

    const graded = await gradePickPool([], SPORT_KEY, SPORT_NAME);
    expect("gradePickPool with an empty pick list issues no GameResult query", findManyCalled, false);
    expect("gradePickPool with an empty pick list returns a clean zero result", { graded: graded.graded, notMatched: graded.notMatched, users: graded.changedUserIds.size }, { graded: 0, notMatched: 0, users: 0 });

    findManyCalled = false;
    const regraded = await regradeFuzzyPool([], SPORT_KEY, SPORT_NAME);
    expect("regradeFuzzyPool with an empty pick list issues no GameResult query", findManyCalled, false);
    expect(
      "regradeFuzzyPool with an empty pick list returns a clean zero result",
      { checked: regraded.checked, upgraded: regraded.upgraded, users: regraded.changedUserIds.size },
      { checked: 0, upgraded: 0, users: 0 }
    );
  }

  // A GameResult row with exactly the columns the table could hold for these
  // tests; the fake read hands back only what the code selects, so grading
  // never silently relies on a dropped column (it would read null).
  const selectShapedGame = (over: Record<string, unknown> = {}) =>
    ({
      id: "gr-shape",
      sportKey: SPORT_KEY,
      createdAt: T,
      gameDate: T,
      homeTeam: "Yankees",
      awayTeam: "Red Sox",
      externalId: "ext-1",
      homeScore: 5,
      awayScore: 3,
      firstFiveHomeScore: null,
      firstFiveAwayScore: null,
      firstInningHomeScore: null,
      firstInningAwayScore: null,
      linescoreJson: null,
      gameNumber: null,
      ...over,
    }) as unknown as GameResult;

  // 5d. Identical grading result (moneyline) off a select-shaped row.
  {
    patch("gameResult.findMany", fakeGameResultFindMany(() => [selectShapedGame()]));
    const updates: { data: { status: string } }[] = [];
    patch("pick.updateMany", async (args: { data: { status: string } }) => {
      updates.push(args);
      return { count: 1 };
    });

    await gradePickPool([pendingPick("shape-ml", { pickedSide: "HOME" })], SPORT_KEY, SPORT_NAME);
    expect("moneyline grades correctly off a row containing only the selected columns", updates[0].data.status, "WIN");
  }

  // 5d(ii). Same, for a quarter bet - proves linescoreJson (no longer in the
  // pool read) is loaded by id for the matched game and read correctly.
  {
    const quarterGame = selectShapedGame({ linescoreJson: [{ home: 4, away: 3 }] });
    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => [quarterGame], reads));
    const updates: { data: { status: string } }[] = [];
    patch("pick.updateMany", async (args: { data: { status: string } }) => {
      updates.push(args);
      return { count: 1 };
    });

    const quarterPick = pendingPick("shape-q1", {
      betType: "TOTAL",
      period: "FIRST_QUARTER",
      betDetail: "Over 6.5 1st Quarter",
      line: 6.5,
      pickedSide: null,
    });
    await gradePickPool([quarterPick], SPORT_KEY, SPORT_NAME);
    expect("1st-quarter total (Q1 combined = 7) grades WIN off the by-id loaded linescoreJson", updates[0].data.status, "WIN");
    expect(
      "the quarter pick's matched game gets one by-id read of id + linescoreJson",
      reads.slice(1).map((r) => ({ where: r.where, select: r.select })),
      [{ where: { id: { in: ["gr-shape"] } }, select: { id: true, linescoreJson: true } }]
    );
  }

  // 5d(iii). Same, for NRFI - proves the firstInning* columns still work.
  {
    const nrfiGame = selectShapedGame({ firstInningHomeScore: 0, firstInningAwayScore: 0 });
    patch("gameResult.findMany", fakeGameResultFindMany(() => [nrfiGame]));
    const updates: { data: { status: string } }[] = [];
    patch("pick.updateMany", async (args: { data: { status: string } }) => {
      updates.push(args);
      return { count: 1 };
    });

    const nrfiPick = pendingPick("shape-nrfi", { betType: "NRFI", betDetail: "NRFI", pickedSide: null });
    await gradePickPool([nrfiPick], SPORT_KEY, SPORT_NAME);
    expect("NRFI (scoreless 1st) grades WIN off the select-shaped row's firstInning columns", updates[0].data.status, "WIN");
  }

  // 5e. Rescheduled/late game: the actual gameDate lands a few hours after
  // the pick's scheduled gameTime (a rain delay, a late start) - still within
  // MAX_GAME_TIME_DRIFT_MS (6h), so it's still an exact match and still
  // grades, off the select-shaped row.
  {
    const delayedGame = selectShapedGame({ gameDate: new Date(T.getTime() + 3 * 3600000) });
    patch("gameResult.findMany", fakeGameResultFindMany(() => [delayedGame]));
    const updates: { data: { status: string } }[] = [];
    patch("pick.updateMany", async (args: { data: { status: string } }) => {
      updates.push(args);
      return { count: 1 };
    });

    await gradePickPool([pendingPick("delayed", { pickedSide: "HOME" })], SPORT_KEY, SPORT_NAME);
    expect("a game that started 3h late (within the 6h drift tolerance) still exact-matches and grades", updates[0].data.status, "WIN");
  }

  // 5f. Wide batch: two picks eight days apart share one pool read (one +-6 h
  // window each) - both still grade off their own games.
  {
    const earlyPickTime = new Date("2026-06-01T12:00:00Z");
    const latePickTime = new Date("2026-06-09T12:00:00Z"); // 8 days later - a wide batch
    const earlyGame = selectShapedGame({ id: "gr-early", gameDate: earlyPickTime, externalId: "ext-early" });
    const lateGame = selectShapedGame({ id: "gr-late", gameDate: latePickTime, externalId: "ext-late" });
    patch("gameResult.findMany", fakeGameResultFindMany(() => [earlyGame, lateGame]));
    const updates: { data: { status: string } }[] = [];
    patch("pick.updateMany", async (args: { data: { status: string } }) => {
      updates.push(args);
      return { count: 1 };
    });

    await gradePickPool(
      [
        pendingPick("wide-early", { gameTime: earlyPickTime, pickedSide: "HOME" }),
        pendingPick("wide-late", { gameTime: latePickTime, pickedSide: "HOME" }),
      ],
      SPORT_KEY,
      SPORT_NAME
    );
    expect("both the early and late pick in a wide batch grade correctly off the one shared, narrowed-select query", updates.length, 2);
    expect(
      "the pick near the edge of the shared window still grades (not silently dropped by the shared query)",
      updates.every((u) => u.data.status === "WIN"),
      true
    );
  }

  // ---- 6. Stale-PENDING exclusion: an unmatchable pick older than the regrade
  // lookback (bad early import: team = bet text, gameTime = import time) must
  // not take a queue slot or widen the candidate GameResult window. The fake
  // tables below honor the where/orderBy/take the code sends, so this proves
  // the query filter, not just that a filter key exists. ----
  {
    const DAY = 86400000;
    const now = Date.now();
    const staleTime = new Date(now - 60 * DAY);
    const recent = (n: number) => new Date(now - n * DAY);

    type Row = Pick & { sportId: string };
    const stale = { ...pendingPick("stale", { homeTeam: "Some bet text", awayTeam: "-", gameTime: staleTime, userId: "u" }), sportId: "s1" } as Row;
    const recents = [1, 2, 3].map(
      (n) => ({ ...pendingPick("recent" + n, { gameTime: recent(n), pickedSide: "HOME", userId: "u" }), sportId: "s1" }) as Row
    );
    const table: Row[] = [stale, ...recents];

    const windows: { gte: Date; lt: Date }[] = [];
    const games = [1, 2, 3].map((n) => gameResult({ gameDate: recent(n), externalId: "g" + n }));
    patch("sport.findUnique", async () => ({ id: "s1", name: SPORT_NAME }));
    // The due read (cron and page path alike), applying the bounds the code sends.
    patch("$queryRaw", fakeDuePickReads(() => table));
    // windows[i]: the envelope (earliest start, latest end) of pool read i's +-6 h windows.
    const readGames = fakeGameResultFindMany(() => games);
    patch("gameResult.findMany", async (args: GameResultRead) => {
      if (args.where.OR) windows.push(poolEnvelope(args));
      return readGames(args);
    });
    const writes: { where: { id: string; status: string } }[] = [];
    patch("pick.updateMany", async (args: { where: { id: string; status: string } }) => {
      writes.push(args);
      return { count: 1 };
    });

    // 6a. Before-fix behavior, reproduced by handing gradePickPool the stale pick
    // directly (what the old unfiltered query did): the window stretches ~60d.
    await gradePickPool([stale, ...recents], SPORT_KEY, SPORT_NAME);
    const beforeDays = (windows[0].lt.getTime() - windows[0].gte.getTime()) / DAY;
    console.log(`candidate window with the stale pick included: ${beforeDays.toFixed(1)} days`);

    // 6b. Cron path with a queue of 3 slots: the stale pick would have been
    // slot #1 (oldest-first). Now it's excluded, all 3 recent picks grade.
    windows.length = 0;
    writes.length = 0;
    const res = await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME, 3);
    const afterDays = (windows[0].lt.getTime() - windows[0].gte.getTime()) / DAY;
    console.log(`candidate window with the stale pick excluded:  ${afterDays.toFixed(1)} days`);
    expect("cron: window no longer reaches back to the stale pick", windows[0].gte.getTime() > staleTime.getTime() + 50 * DAY, true);
    expect("cron: window is bounded by the recent picks (<= 2d between them + 12 h margin)", afterDays <= 2.51, true);
    expect("cron: stale pick took no slot; all 3 recent picks graded", { graded: res.graded, remaining: res.remaining }, { graded: 3, remaining: 0 });
    expect("cron: stale pick was never written", writes.map((w) => w.where.id).sort(), ["recent1", "recent2", "recent3"]);
    expect("cron: every write is still gated on status: PENDING", writes.every((w) => w.where.status === "PENDING"), true);

    // 6c. Per-user page path (gradePendingPicks) applies the same cutoff.
    windows.length = 0;
    writes.length = 0;
    await gradePendingPicks("u", SPORT_NAME, SPORT_KEY);
    expect("page-load: stale pick excluded from the pool", writes.map((w) => w.where.id).sort(), ["recent1", "recent2", "recent3"]);
    expect("page-load: window excludes the stale pick's date", windows[0].gte.getTime() > staleTime.getTime() + 50 * DAY, true);

    // 6d. Boundary: a pick just inside the lookback still grades.
    const edge = { ...pendingPick("edge", { gameTime: new Date(now - (REGRADE_LOOKBACK_DAYS * DAY - 3600000)), userId: "u" }), sportId: "s1" } as Row;
    table.push(edge);
    games.push(gameResult({ gameDate: edge.gameTime, externalId: "gedge" }));
    writes.length = 0;
    await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME);
    expect("pick 1h inside the lookback still auto-grades", writes.some((w) => w.where.id === "edge"), true);

    // 6e. The stale pick stays PENDING and can still be graded by hand.
    const manualUpdates: { where: { id: string }; data: { status: string; gradedAt?: Date } }[] = [];
    patch("pick.findFirst", async () => stale);
    patch("pick.update", async (args: (typeof manualUpdates)[number]) => {
      manualUpdates.push(args);
      return { ...stale, ...args.data };
    });
    // No recipients: the manual grade has no copies to carry to.
    patch("pickRecipient.findMany", async () => []);
    await updatePickStatus("user-stale", "stale", "WIN");
    expect(
      "manual grading of the stale pick still works (status set, gradedAt stamped)",
      { id: manualUpdates[0].where.id, status: manualUpdates[0].data.status, stamped: manualUpdates[0].data.gradedAt instanceof Date },
      { id: "stale", status: "WIN", stamped: true }
    );
    expect("stale pick row itself was untouched by auto-grading", stale.status, "PENDING");
  }

  // ---- 7. Same exclusion for parlay legs (gradeAllPendingLegs) ----
  {
    const DAY = 86400000;
    const now = Date.now();
    const mkLeg = (id: string, gameTime: Date, over: Partial<Leg> = {}) =>
      ({
        id,
        parlayBetId: "P-" + id,
        legIndex: 0,
        sportId: "s1",
        status: "PENDING",
        betType: "MONEYLINE",
        period: "FULL_GAME",
        betDetail: "Yankees ML",
        line: null,
        homeTeam: "Yankees",
        awayTeam: "Red Sox",
        pickedSide: "HOME",
        gameTime,
        ...over,
      }) as unknown as Leg;
    const staleLeg = mkLeg("stale-leg", new Date(now - 60 * DAY), { homeTeam: "junk", awayTeam: "-" });
    const recentLeg = mkLeg("recent-leg", new Date(now - 1 * DAY));
    const legTable = [staleLeg, recentLeg];
    const legMatches = (l: Leg, where: { status?: string; gameTime?: { gte: Date } }) =>
      l.status === where.status && (!where.gameTime || l.gameTime.getTime() >= where.gameTime.gte.getTime());

    patch("sport.findUnique", async () => ({ id: "s1", name: SPORT_NAME }));
    patch("leg.count", async ({ where }: { where: never }) => legTable.filter((l) => legMatches(l, where)).length);
    patch("leg.findMany", async ({ where, take }: { where: never; take: number }) => {
      if ((where as { status?: string }).status !== "PENDING") return [{ status: "WIN" }];
      return legTable.filter((l) => legMatches(l, where)).slice(0, take);
    });
    let legWindow: { gte: Date; lt: Date } | null = null;
    const readLegGames = fakeGameResultFindMany(() => [gameResult({ gameDate: recentLeg.gameTime })]);
    patch("gameResult.findMany", async (args: GameResultRead) => {
      if (args.where.OR) legWindow = poolEnvelope(args);
      return readLegGames(args);
    });
    const legWrites: string[] = [];
    patch("leg.updateMany", async (args: { where: { id: string; status: string } }) => {
      legWrites.push(args.where.id + ":" + args.where.status);
      return { count: 1 };
    });
    patch("parlayBet.findUnique", async () => ({ status: "PENDING" }));
    patch("parlayBet.updateMany", async () => ({ count: 1 }));

    const res = await gradeAllPendingLegs(SPORT_KEY, SPORT_NAME, 1);
    expect("legs: stale leg took no slot; the recent leg graded", { graded: res.graded, remaining: res.remaining }, { graded: 1, remaining: 0 });
    expect("legs: only the recent leg was written, still PENDING-gated", legWrites, ["recent-leg:PENDING"]);
    expect(
      "legs: candidate window no longer reaches back to the stale leg",
      legWindow !== null && (legWindow as { gte: Date }).gte.getTime() > staleLeg.gameTime.getTime() + 50 * DAY,
      true
    );
  }

  // ---- 8. The pending count runs only when a batch overflows the cap ----
  // gradeAllPendingPicks / gradeAllPendingLegs read up to cap + 1 rows; a batch
  // that fits means remaining = 0 with no count() statement at all.
  {
    const DAY = 86400000;
    const now = Date.now();
    type Row = Pick & { sportId: string };
    const mk = (n: number) =>
      ({ ...pendingPick("cap" + n, { gameTime: new Date(now - n * 3600000) }), sportId: "s1" }) as Row;
    let table: Row[] = [];
    const dueReads: DueRead[] = [];
    patch("sport.findUnique", async () => ({ id: "s1", name: SPORT_NAME }));
    patch("$queryRaw", fakeDuePickReads(() => table, dueReads));
    // The count() statements, and the LIMIT of each row read, since the last reset.
    const counted = () => dueReads.filter((r) => r.kind === "count").length;
    const limits = () => dueReads.filter((r) => r.kind === "read").map((r) => r.limit);
    patch("gameResult.findMany", async () => [1, 2, 3, 4, 5].map((n) => gameResult({ gameDate: new Date(now - n * 3600000), externalId: "cg" + n })));
    const written: string[] = [];
    patch("pick.updateMany", async (args: { where: { id: string } }) => {
      written.push(args.where.id);
      return { count: 1 };
    });
    patch("pickGradeFailure.deleteMany", async () => ({ count: 0 }));

    // 8a. Nothing due: one findMany, no count, no pool read.
    table = [];
    const empty = await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME, 3);
    expect("cap: nothing due -> remaining 0, no count() call", { remaining: empty.remaining, countCalls: counted(), takes: limits() }, { remaining: 0, countCalls: 0, takes: [4] });

    // 8b. Exactly the cap: the batch fits, still no count.
    table = [1, 2, 3].map(mk);
    dueReads.length = 0;
    const fits = await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME, 3);
    expect("cap: batch == cap -> remaining 0, no count() call", { remaining: fits.remaining, countCalls: counted() }, { remaining: 0, countCalls: 0 });

    // 8c. Overflow: only the first `cap` rows are graded, one count() gives the backlog.
    table = [1, 2, 3, 4, 5].map(mk);
    written.length = 0;
    dueReads.length = 0;
    const over = await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME, 3);
    expect("cap: overflow -> exactly one count(), remaining = total - cap", { remaining: over.remaining, countCalls: counted() }, { remaining: 2, countCalls: 1 });
    expect("cap: overflow grades only the oldest `cap` picks (the extra row is not graded)", written.sort(), ["cap3", "cap4", "cap5"]);
    expect(
      "cap: the read and its count share one `now` and the same bounds",
      dueReads.map((r) => [r.sportId, r.gte.getTime(), r.lte.getTime(), r.now.getTime()]).every((v, _, all) => JSON.stringify(v) === JSON.stringify(all[0])),
      true
    );

    // 8d'. The default cap is still 500: a read of 501 rows, oldest gameTime first.
    // 30 s apart, all inside the last 5 h (a miss isn't written up before 8 h).
    table = Array.from({ length: 502 }, (_, i) => ({ ...pendingPick("big" + i, { gameTime: new Date(now - (i + 1) * 30000) }), sportId: "s1" }) as Row);
    written.length = 0;
    dueReads.length = 0;
    const big = await gradeAllPendingPicks(SPORT_KEY, SPORT_NAME);
    expect("cap 500: LIMIT 501, one count, remaining 2", { limits: limits(), countCalls: counted(), remaining: big.remaining }, { limits: [501], countCalls: 1, remaining: 2 });

    // 8d. Legs: same rule.
    let legCount = 0;
    const legRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: "L" + i, parlayBetId: "PB" + i, status: "PENDING", sportId: "s1", homeTeam: "x", awayTeam: "y", gameTime: new Date(now - DAY) }));
    let legTable = legRows(0);
    patch("leg.count", async () => {
      legCount++;
      return legTable.length;
    });
    patch("leg.findMany", async ({ where, take }: { where: { status?: string }; take: number }) =>
      where.status === "PENDING" ? legTable.slice(0, take) : []
    );
    patch("gameResult.findMany", async () => []);
    const l0 = await gradeAllPendingLegs(SPORT_KEY, SPORT_NAME, 2);
    legTable = legRows(2);
    const l2 = await gradeAllPendingLegs(SPORT_KEY, SPORT_NAME, 2);
    expect("legs cap: empty and exactly-cap batches run no count()", { r0: l0.remaining, r2: l2.remaining, legCount }, { r0: 0, r2: 0, legCount: 0 });
    legTable = legRows(5);
    const l5 = await gradeAllPendingLegs(SPORT_KEY, SPORT_NAME, 2);
    expect("legs cap: overflow -> one count(), remaining = total - cap, only `cap` legs tried", { r: l5.remaining, legCount, tried: l5.notMatched }, { r: 3, legCount: 1, tried: 2 });
  }

  restoreAll();
  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
  if (failures > 0) process.exit(1);
}

main();
