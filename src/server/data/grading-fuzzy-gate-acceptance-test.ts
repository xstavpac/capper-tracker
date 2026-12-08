// The grade-picks cron's fuzzy-recheck gate (grading-run.ts):
//
//   1. fuzzyRecheckGate: "since" = last OK run start - 5 min; "all" for the
//      daily sweep (first run at/after 07:00 UTC) and when there's no OK run in
//      the last 2 h; midnight UTC is not special.
//   2. The reads: cron_runs (one row, startedAt only), game_results new finals
//      (createdAt + lookback bound, gameDate only), fuzzy picks (narrow select,
//      +-6 h windows around those finals) - and NO fuzzy read when nothing new.
//   3. What re-checks a pick: a final stored since the last run within 6 h of
//      it; a final this run's score refresh corrected (teams-only too); the
//      sweep. A pick with no new final nearby is never read.
//   4. Timeline equivalence: over randomized arrivals of finals, the gated cron
//      upgrades every fuzzy pick in the SAME run, to the SAME status, as the
//      ungated cron (finals arrive by insert, as createdAt sees them).
//
// Pure: prisma methods are swapped for in-memory fakes; Date.now is moved by
// the timeline. Run with:
//   npx tsx src/server/data/grading-fuzzy-gate-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { GameResult } from "@prisma/client";
import { FUZZY_REGRADE_PICK_SELECT, readNewFinalTimes, REGRADE_LOOKBACK_DAYS } from "@/server/data/grading";
import { fuzzyRecheckGate, gradeSportRun, loadGradeRunGates, type FuzzyRecheckGate } from "@/server/data/grading-run";
import { fakeGameResultFindMany, type GameResultRead } from "@/server/data/__fixtures__/fake-game-result-reads";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const NCAAB = "basketball_ncaab";

function patch(path: string, fn: unknown) {
  const [model, method] = path.includes(".") ? path.split(".") : [null, path];
  const target = (model ? (prisma as unknown as Record<string, Record<string, unknown>>)[model] : prisma) as Record<string, unknown>;
  target[method] = fn;
}

type Final = Partial<GameResult> & { id: string; sportKey: string; gameDate: Date; createdAt: Date; homeTeam: string; awayTeam: string; externalId: string };
const final = (id: string, gameIso: string, createdIso: string, home: string, away: string, homeScore: number, awayScore: number): Final => ({
  id,
  sportKey: NCAAB,
  externalId: "ext-" + id,
  gameDate: new Date(gameIso),
  createdAt: new Date(createdIso),
  homeTeam: home,
  awayTeam: away,
  homeScore,
  awayScore,
  firstFiveHomeScore: null,
  firstFiveAwayScore: null,
  firstInningHomeScore: null,
  firstInningAwayScore: null,
  linescoreJson: null,
  gameNumber: null,
});

type FuzzyRow = {
  id: string;
  userId: string;
  sportId: string;
  status: string;
  gradedViaFuzzyMatch: boolean;
  gameTime: Date;
  homeTeam: string;
  awayTeam: string;
  betDetail: string | null;
  betType: string;
  period: string;
  line: number | null;
  pickedSide: string | null;
  gameNumber: number | null;
  propMarket: null;
  playerName: null;
  notes: string;
};
const fuzzyPick = (id: string, iso: string, home: string, away: string, status: string): FuzzyRow => ({
  id,
  userId: "u-" + id,
  sportId: "s1",
  status,
  gradedViaFuzzyMatch: true,
  gameTime: new Date(iso),
  homeTeam: home,
  awayTeam: away,
  betDetail: null,
  betType: "MONEYLINE",
  period: "FULL_GAME",
  line: null,
  pickedSide: "HOME",
  gameNumber: null,
  propMarket: null,
  playerName: null,
  notes: "a column the fuzzy read must not select",
});

type PickWhere = {
  sportId?: string;
  status?: string | { in: string[] };
  gradedViaFuzzyMatch?: boolean;
  gameTime?: { gte?: Date; lte?: Date };
  OR?: { gameTime: { gte: Date; lte: Date } }[];
};
type PickRead = { where: PickWhere; select?: Record<string, true>; take?: number };

// pick.findMany over in-memory rows, applying the where/select the code sends.
function fakePicks(rows: () => FuzzyRow[], log: PickRead[]) {
  return async (args: PickRead) => {
    log.push(args);
    const w = args.where;
    const hits = rows()
      .filter((r) => (w.sportId === undefined || r.sportId === w.sportId) && (w.gradedViaFuzzyMatch === undefined || r.gradedViaFuzzyMatch === w.gradedViaFuzzyMatch))
      .filter((r) => (typeof w.status === "object" ? w.status.in.includes(r.status) : true))
      .filter((r) => !w.gameTime?.gte || r.gameTime >= w.gameTime.gte)
      .filter((r) => !w.OR || w.OR.some((o) => r.gameTime >= o.gameTime.gte && r.gameTime <= o.gameTime.lte))
      .sort((a, b) => +b.gameTime - +a.gameTime)
      .slice(0, args.take ?? Infinity);
    return hits.map((r) => (args.select ? Object.fromEntries(Object.keys(args.select).map((k) => [k, r[k as keyof FuzzyRow]])) : { ...r }));
  };
}

function stubTheRest(writes: { id: string; status: unknown }[], rows: () => FuzzyRow[]) {
  patch("sport.findUnique", async () => ({ id: "s1" }));
  patch("sentParlayLeg.findMany", async () => []);
  patch("leg.findMany", async () => []);
  patch("pick.updateMany", async ({ where, data }: { where: { id: string; gradedViaFuzzyMatch?: boolean }; data: { status: string; gradedViaFuzzyMatch: boolean } }) => {
    const row = rows().find((r) => r.id === where.id);
    if (!row || (where.gradedViaFuzzyMatch !== undefined && row.gradedViaFuzzyMatch !== where.gradedViaFuzzyMatch)) return { count: 0 };
    row.status = data.status;
    row.gradedViaFuzzyMatch = data.gradedViaFuzzyMatch;
    writes.push({ id: where.id, status: data.status });
    return { count: 1 };
  });
  patch("$executeRaw", async () => 0);
  // The due-pending read (SQL): no pending picks in these cases.
  patch("$queryRaw", async () => []);
}

async function main() {
  // ---- 1. The gate rules (pure) ----
  {
    const at = (iso: string) => new Date(iso);
    const since = (g: FuzzyRecheckGate) => (g.mode === "since" ? g.since.toISOString() : g.mode + ":" + g.why);
    expect("no OK run ever -> all", since(fuzzyRecheckGate(null, at("2026-12-01T12:00:00Z"))), "all:no recent OK run");
    expect("last OK run 2 h 1 min ago -> all", since(fuzzyRecheckGate(at("2026-12-01T09:59:00Z"), at("2026-12-01T12:00:00Z"))), "all:no recent OK run");
    expect("last OK run exactly 2 h ago -> since (the gap must exceed 2 h)", since(fuzzyRecheckGate(at("2026-12-01T10:00:00Z"), at("2026-12-01T12:00:00Z"))), "2026-12-01T09:55:00.000Z");
    expect("normal 15-min cadence -> since = last start - 5 min", since(fuzzyRecheckGate(at("2026-12-01T11:45:00Z"), at("2026-12-01T12:00:00Z"))), "2026-12-01T11:40:00.000Z");
    expect("first run at/after 07:00 UTC -> daily sweep", since(fuzzyRecheckGate(at("2026-12-01T06:45:01Z"), at("2026-12-01T07:00:01Z"))), "all:daily sweep");
    expect("the run after the sweep -> since again", since(fuzzyRecheckGate(at("2026-12-01T07:00:01Z"), at("2026-12-01T07:15:01Z"))), "2026-12-01T06:55:01.000Z");
    expect("crossing midnight UTC is not a sweep", since(fuzzyRecheckGate(at("2026-11-30T23:45:00Z"), at("2026-12-01T00:00:00Z"))), "2026-11-30T23:40:00.000Z");
    expect("a missed 07:00 run still sweeps on the next one (07:15)", since(fuzzyRecheckGate(at("2026-12-01T06:45:00Z"), at("2026-12-01T07:15:00Z"))), "all:daily sweep");
  }

  // ---- 2. The reads the gate sends ----
  {
    const cronReads: unknown[] = [];
    patch("cronRun.findFirst", async (args: unknown) => {
      cronReads.push(args);
      return { startedAt: new Date("2026-12-01T11:45:00Z") };
    });
    const now = new Date("2026-12-01T12:00:00Z");
    const { fuzzyGate: gate } = await loadGradeRunGates(now);
    expect("loadGradeRunGates: fuzzy since = previous OK start - 5 min", gate.mode === "since" ? gate.since.toISOString() : gate, "2026-12-01T11:40:00.000Z");
    expect("cron_runs read: the latest OK grade-picks run before now, startedAt only", cronReads, [
      { where: { name: "grade-picks", status: "OK", startedAt: { lt: now.toISOString() } }, orderBy: { startedAt: "desc" }, select: { startedAt: true } },
    ].map((r) => JSON.parse(JSON.stringify(r))));

    const reads: GameResultRead[] = [];
    patch("gameResult.findMany", fakeGameResultFindMany(() => [], reads));
    const realNow = Date.now;
    Date.now = () => now.getTime();
    await readNewFinalTimes(NCAAB, new Date("2026-12-01T11:40:00Z"));
    Date.now = realNow;
    expect("new-finals read: sport + createdAt since + the lookback bound, gameDate only", JSON.parse(JSON.stringify(reads[0])), {
      where: {
        sportKey: NCAAB,
        createdAt: { gte: "2026-12-01T11:40:00.000Z" },
        gameDate: { gte: new Date(now.getTime() - REGRADE_LOOKBACK_DAYS * DAY - 6 * H).toISOString() },
      },
      select: { gameDate: true },
    });
  }

  // ---- 3. What re-checks a pick ----
  {
    const NOW = Date.parse("2026-11-30T23:00:00Z");
    const realNow = Date.now;
    Date.now = () => NOW;
    const gate: FuzzyRecheckGate = { mode: "since", since: new Date(NOW - 20 * MIN) };
    // Two fuzzy picks graded LOSS off a nickname match; each now has an exact final in the table.
    const near = () => fuzzyPick("near", "2026-11-30T19:00:00Z", "Duke Blue Devils", "Kansas Jayhawks", "LOSS");
    const far = () => fuzzyPick("far", "2026-11-24T19:00:00Z", "Auburn Tigers", "LSU Tigers", "LOSS");
    let rows: FuzzyRow[] = [];
    let finals: Final[] = [];
    const writes: { id: string; status: unknown }[] = [];
    const pickReads: PickRead[] = [];
    const grReads: GameResultRead[] = [];
    const reset = (f: Final[]) => {
      rows = [near(), far()];
      finals = f;
      writes.length = 0;
      pickReads.length = 0;
      grReads.length = 0;
    };
    patch("pick.findMany", fakePicks(() => rows, pickReads));
    patch("gameResult.findMany", fakeGameResultFindMany(() => finals, grReads));
    stubTheRest(writes, () => rows);
    const fuzzyReads = () => pickReads.filter((r) => r.where.gradedViaFuzzyMatch === true);
    // Both exact finals stored long before the last run - nothing new.
    const oldNear = final("g-near", "2026-11-30T19:05:00Z", "2026-11-30T21:30:00Z", "Duke Blue Devils", "Kansas Jayhawks", 80, 70);
    const oldFar = final("g-far", "2026-11-24T19:00:00Z", "2026-11-24T22:00:00Z", "Auburn Tigers", "LSU Tigers", 70, 60);

    // 3a. Nothing new since the last run: no fuzzy pick read at all.
    reset([oldNear, oldFar]);
    const quiet = await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: gate, changes: [] });
    expect("nothing new: no fuzzy pick read, nothing re-checked", [fuzzyReads().length, quiet.regrading.checked, writes.length], [0, 0, 0]);

    // 3b. An exact final for "near" lands now: only "near" is read and upgraded.
    reset([{ ...oldNear, createdAt: new Date(NOW - 5 * MIN) }, oldFar]);
    const fresh = await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: gate, changes: [] });
    expect("a new final 5 min after kickoff: one fuzzy read, +-6 h around it", fuzzyReads().map((r) => r.where.OR?.map((o) => [o.gameTime.gte.toISOString(), o.gameTime.lte.toISOString()])), [
      [["2026-11-30T13:05:00.000Z", "2026-12-01T01:05:00.000Z"]],
    ]);
    expect("...with the narrow select (14 columns, no `notes` etc.)", fuzzyReads()[0].select, FUZZY_REGRADE_PICK_SELECT);
    expect("...only the nearby pick re-checked and upgraded (LOSS -> WIN)", [fresh.regrading.checked, writes], [1, [{ id: "near", status: "WIN" }]]);

    // 3c. A final 6 h + 1 min from the pick's time doesn't re-check it.
    reset([{ ...oldNear, gameDate: new Date("2026-12-01T01:01:00Z"), createdAt: new Date(NOW - 5 * MIN) }, oldFar]);
    const edge = await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: gate, changes: [] });
    expect("a new final 6 h 1 min away: pick not read (it couldn't match it anyway)", [edge.regrading.checked, writes.length], [0, 0]);

    // 3d. This run's score refresh corrected an old final's teams (teams-only change, no gameDate in the change).
    reset([oldNear, oldFar]);
    const corrected = await gradeSportRun(NCAAB, "NCAAB", {
      fuzzyGate: gate,
      changes: [{ sportKey: NCAAB, externalId: "ext-g-far", teams: { from: "Auburn / LSU", to: "Auburn Tigers / LSU Tigers" } }],
    });
    expect("an in-run teams correction re-checks the pick near that final (read by externalId)", [corrected.regrading.checked, writes], [1, [{ id: "far", status: "WIN" }]]);
    expect("...the change's game time came from one externalId read", grReads.filter((r) => r.where.externalId).map((r) => r.where.externalId), [{ in: ["ext-g-far"] }]);
    // A change in another sport is ignored.
    reset([oldNear, oldFar]);
    await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: gate, changes: [{ sportKey: "basketball_nba", externalId: "ext-g-far", teams: { from: "a", to: "b" } }] });
    expect("a change in another sport re-checks nothing here", [fuzzyReads().length, writes.length], [0, 0]);

    // 3e. Sweep: every fuzzy pick, as before.
    reset([oldNear, oldFar]);
    const sweep = await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: { mode: "all", why: "daily sweep" }, changes: [] });
    expect("daily sweep: both picks read and upgraded, no window", [fuzzyReads()[0].where.OR ?? "no window", sweep.regrading.checked, writes.length], ["no window", 2, 2]);

    // 3f. No gate passed (wrappers, tests): every fuzzy pick, as before.
    reset([oldNear, oldFar]);
    const ungated = await gradeSportRun(NCAAB, "NCAAB");
    expect("no gate given: every fuzzy pick re-checked", [ungated.regrading.checked, writes.length], [2, 2]);
    Date.now = realNow;
  }

  // ---- 4. Timeline equivalence: gated vs ungated cron, run by run ----
  {
    const teams = ["Duke Blue Devils", "Kansas Jayhawks", "Kentucky Wildcats", "Gonzaga Bulldogs", "Butler Bulldogs", "Auburn Tigers", "LSU Tigers", "Purdue Boilermakers", "Iowa Hawkeyes", "Baylor Bears"];
    let seed = 1201;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const START = Date.parse("2026-11-20T00:00:00Z");
    const RUNS = 4 * 24 * 6; // six days of 15-minute runs
    type Case = { finals: Final[]; picks: FuzzyRow[] };
    const build = (): Case => {
      const finals: Final[] = [];
      const picks: FuzzyRow[] = [];
      for (let i = 0; i < 60; i++) {
        const h = Math.floor(rnd() * teams.length);
        const a = (h + 1 + Math.floor(rnd() * (teams.length - 1))) % teams.length;
        const game = START + Math.floor(rnd() * 5 * DAY);
        // The exact final lands 2-40 h after the game (late feeds, pick-gated NCAAB finals);
        // some games get two rows (a rematch the next day), some none at all.
        const created = game + 2 * H + Math.floor(rnd() * 38 * H);
        if (rnd() < 0.85) {
          finals.push(final(`f${i}`, new Date(game + Math.floor(rnd() * 3 * H)).toISOString(), new Date(created).toISOString(), teams[h], teams[a], 60 + Math.floor(rnd() * 30), 60 + Math.floor(rnd() * 30)));
        }
        if (rnd() < 0.2) {
          finals.push(final(`r${i}`, new Date(game + DAY).toISOString(), new Date(created + DAY).toISOString(), teams[h], teams[a], 70, 65));
        }
        // The fuzzy-graded pick: stored time drifts up to +-5 h; graded fuzzy before the exact final existed.
        picks.push(fuzzyPick(`p${i}`, new Date(game + Math.floor((rnd() * 2 - 1) * 5 * H)).toISOString(), teams[h], teams[a], rnd() < 0.5 ? "WIN" : "LOSS"));
      }
      return { finals, picks };
    };

    const simulate = async (c: Case, gated: boolean) => {
      const rows = c.picks.map((p) => ({ ...p, gameTime: new Date(p.gameTime) }));
      const firstChange = new Map<string, { run: number; status: string }>();
      let now = START;
      const realNow = Date.now;
      Date.now = () => now;
      patch("gameResult.findMany", fakeGameResultFindMany(() => c.finals.filter((f) => f.createdAt.getTime() <= now)));
      patch("pick.findMany", fakePicks(() => rows, []));
      const writes: { id: string; status: unknown }[] = [];
      stubTheRest(writes, () => rows);
      let lastOk: number | null = null;
      let fuzzyChecks = 0;
      for (let run = 0; run < RUNS; run++) {
        now = START + run * 15 * MIN + 1000;
        const gate = gated ? fuzzyRecheckGate(lastOk === null ? null : new Date(lastOk), new Date(now)) : undefined;
        writes.length = 0;
        const r = await gradeSportRun(NCAAB, "NCAAB", { fuzzyGate: gate, changes: [] });
        fuzzyChecks += r.regrading.checked;
        for (const w of writes) if (!firstChange.has(w.id)) firstChange.set(w.id, { run, status: String(w.status) });
        lastOk = now;
      }
      Date.now = realNow;
      return { firstChange, fuzzyChecks };
    };

    let mismatches = 0;
    let upgrades = 0;
    let oldChecks = 0;
    let newChecks = 0;
    for (let k = 0; k < 4; k++) {
      const c = build();
      const old = await simulate(c, false);
      const gated = await simulate(c, true);
      upgrades += old.firstChange.size;
      oldChecks += old.fuzzyChecks;
      newChecks += gated.fuzzyChecks;
      const ids = new Set([...old.firstChange.keys(), ...gated.firstChange.keys()]);
      for (const id of ids) if (JSON.stringify(old.firstChange.get(id)) !== JSON.stringify(gated.firstChange.get(id))) mismatches++;
    }
    console.log(`timeline: ${upgrades} upgrades over 4 x ${RUNS} runs; fuzzy picks checked ungated ${oldChecks}, gated ${newChecks}`);
    expect("every upgrade happens in the same run, to the same status, gated or not", mismatches, 0);
    expect("the timeline exercised real upgrades", upgrades > 50, true);
    expect("the gate checked far fewer fuzzy picks", newChecks * 10 < oldChecks, true);
  }

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURE(S)"}`);
  if (failures > 0) process.exit(1);
}

main();
