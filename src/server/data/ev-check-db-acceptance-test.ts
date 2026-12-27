// The +EV insert stamp and the ev-check cron, against REAL Postgres (local dev DB, or CI's).
//
// Proves the statements, not the math (ev-acceptance-test.ts / ev-stamp-acceptance-test.ts do that):
//   - the insert (createPicksWithEntitlementCheck) stamps EV columns: positive / unavailable / none, T-20 skip
//   - readDueSlots returns (sport, start time) pairs for due checks only, and nothing when nothing is due
//   - a run claims each pick once: a second run claims nothing and makes no request
//   - ONE Odds API request per sport per run, only the markets needed
//   - T-2 writes the closing number and locks; nothing is written to a game that has started
//   - a failed request gives the claim back
//   - a spread pick off Pinnacle's main number is priced from Pinnacle's alternate line (one per-event call), and the
//     per-run budget caps those calls
// The Odds API is mockFetch (never the network). Rows are created under a unique tag and deleted by id at the end.
// Refuses to run unless DATABASE_URL and DIRECT_URL point at localhost.
// Run: npx tsx src/server/data/ev-check-db-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { mockFetch } from "./__fixtures__/mock-fetch";
import { createPicksWithEntitlementCheck, type PickInsertData } from "./subscriptions";
import { readDueSlots, runEvChecks } from "./ev-check";

const env = process.env as Record<string, string | undefined>;
env.ODDS_API_KEY = "test-key-never-sent-anywhere";
for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
  const raw = env[name];
  if (!raw) continue;
  const host = new URL(raw).hostname;
  console.log(`${name} host: ${host}`);
  if (host !== "localhost" && host !== "127.0.0.1") {
    console.error(`REFUSING to run: ${name} is not localhost`);
    process.exit(2);
  }
}

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const TAG = "evchk" + Date.now().toString(36);
const HOME = "Edmonton Oilers";
const AWAY = "Columbus Blue Jackets";
const HOME2 = "Toronto Maple Leafs";
const AWAY2 = "Boston Bruins";

let oddsStatus = 200;
// Pinnacle -180 / +160 for every game: fair home ~62.6%.
const ODDS_HEADERS = { "x-requests-remaining": "19000", "x-requests-used": "1000", "x-requests-last": "1" };
const fetches = mockFetch((url) => {
  if (!url.hostname.endsWith("the-odds-api.com")) return undefined;
  if (oddsStatus !== 200) return new Response(JSON.stringify({ message: "boom" }), { status: oddsStatus });
  // Per-event alternate lines: Pinnacle lists -3.5 (+110) / +3.5 (-130) for every game.
  const alt = /\/events\/([^/]+)\/odds$/.exec(url.pathname);
  if (alt) {
    const g = schedule.find((x) => "ev-" + x.home === decodeURIComponent(alt[1]));
    if (!g) return new Response(JSON.stringify({ message: "no event" }), { status: 404 });
    const outcomes = [{ name: g.home, point: -3.5, price: 110 }, { name: g.away, point: 3.5, price: -130 }, { name: g.home, point: -2.5, price: -110 }, { name: g.away, point: 2.5, price: -110 }];
    return new Response(
      JSON.stringify({ id: "ev-" + g.home, commence_time: g.at.toISOString(), home_team: g.home, away_team: g.away, bookmakers: [{ key: "pinnacle", markets: [{ key: "alternate_spreads", outcomes }] }] }),
      { status: 200, headers: ODDS_HEADERS }
    );
  }
  const from = Date.parse(url.searchParams.get("commenceTimeFrom")!);
  const to = Date.parse(url.searchParams.get("commenceTimeTo")!);
  const games = schedule
    .filter((g) => g.at.getTime() >= from && g.at.getTime() <= to)
    .map((g) => ({
      id: "ev-" + g.home,
      sport_key: "icehockey_nhl",
      home_team: g.home,
      away_team: g.away,
      commence_time: g.at.toISOString(),
      // Pinnacle's main spread is -2.5 for every game.
      bookmakers: [
        {
          key: "pinnacle",
          markets: [
            { key: "h2h", outcomes: [{ name: g.home, price: -180 }, { name: g.away, price: 160 }] },
            { key: "spreads", outcomes: [{ name: g.home, point: -2.5, price: -110 }, { name: g.away, point: 2.5, price: -110 }] },
          ],
        },
      ],
    }));
  return new Response(JSON.stringify(games), { status: 200, headers: ODDS_HEADERS });
});
const schedule: { home: string; away: string; at: Date }[] = [];

async function main() {
  const t0 = Date.now();
  const now = new Date(t0);
  const at = (min: number) => new Date(t0 + min * 60_000);

  const user = await prisma.user.create({ data: { supabaseId: `${TAG}-u`, email: `${TAG}@example.test` }, select: { id: true } });
  const capper = await prisma.capper.create({ data: { userId: user.id, name: `${TAG} capper`, source: "OTHER" }, select: { id: true } });
  let sport = await prisma.sport.findUnique({ where: { name: "NHL" }, select: { id: true } });
  const createdSport = !sport;
  if (!sport) sport = await prisma.sport.create({ data: { name: "NHL" }, select: { id: true } });
  const pickIds: string[] = [];
  const EV_CALLERS = ["ev-check", "ev-check-alt"];
  const usageIdsBefore = new Set((await prisma.oddsApiUsageLog.findMany({ where: { caller: { in: EV_CALLERS } }, select: { id: true } })).map((r) => r.id));

  try {
    const base = { capperId: capper.id, sportId: sport.id, units: 1, period: "FULL_GAME" as const, oddsSource: "STATED" as const };
    // 21 min out: inside the T-20 window (18-22) and more than 20 min after the insert, so T-20 is not skipped.
    const t20Time = at(21);
    const t2Time = at(2);
    // E: our start 20.5 min out, the Odds API lists it 10 min later (NBA/NHL style): must still match.
    const offsetTime = at(20.5); // > 20 min after the insert, so T-20 is not skipped
    schedule.push({ home: HOME, away: AWAY, at: t20Time }, { home: HOME2, away: AWAY2, at: t2Time }, { home: "Winnipeg Jets", away: "Dallas Stars", at: at(30.5) });
    const rows: PickInsertData[] = [
      // A: T-20 due, +EV at import.
      { ...base, homeTeam: HOME, awayTeam: AWAY, betType: "MONEYLINE", betDetail: "Edmonton Oilers ML", odds: -142, pickedSide: "HOME", gameTime: t20Time, evImportPct: 3.96, evFairProb: 0.61, evSource: "consensus" },
      // B: T-2 due; imported 2 min out, so T-20 is skipped at insert.
      { ...base, homeTeam: HOME2, awayTeam: AWAY2, betType: "MONEYLINE", betDetail: "Toronto Maple Leafs ML", odds: -150, pickedSide: "HOME", gameTime: t2Time },
      // C: a prop - no EV at all.
      { ...base, homeTeam: HOME, awayTeam: AWAY, betType: "PLAYER_PROP", betDetail: "Connor McDavid over 1.5 points", odds: -120, gameTime: t20Time, evImportPct: 9 },
      // D: between the windows - not due (and imported 10 min out, so its T-20 is skipped at insert).
      { ...base, homeTeam: HOME, awayTeam: AWAY, betType: "MONEYLINE", betDetail: "Columbus Blue Jackets ML", odds: 150, pickedSide: "AWAY", gameTime: at(10) },
      // E: see offsetTime. Unavailable at import, with the reason the import recorded.
      { ...base, homeTeam: "Winnipeg Jets", awayTeam: "Dallas Stars", betType: "MONEYLINE", betDetail: "Jets ML", odds: -142, pickedSide: "HOME", gameTime: offsetTime, evUnavailableReason: "insufficient_books" },
      // P: T-20 time, but its price is Pinnacle's own. A total, so a claim would add `totals` to the request below.
      { ...base, homeTeam: HOME, awayTeam: AWAY, betType: "TOTAL", betDetail: "Over 6.5", line: 6.5, odds: -108, oddsSource: "MARKET", oddsBook: "pinnacle", gameTime: t20Time, evImportPct: -3 },
    ];
    const res = await createPicksWithEntitlementCheck(user.id, rows);
    if (!res.allowed) throw new Error("insert refused");
    pickIds.push(...res.created.map((c) => c.id));
    const [a, b, c, d, e, p] = pickIds;
    const read = (id: string) =>
      prisma.pick.findUnique({
        where: { id },
        select: { evStatus: true, evImportPct: true, evCheckedAt: true, evCurrentPct: true, evClosePct: true, evSource: true, evT20DoneAt: true, evT2DoneAt: true, evSharpOdds: true, evUnavailableReason: true },
      });
    const rp = await read(p);
    expect("P (Pinnacle price) inserted unavailable / priced_at_sharp, checks done, no number", [rp?.evStatus, rp?.evUnavailableReason, rp?.evImportPct, rp?.evT20DoneAt !== null, rp?.evT2DoneAt !== null], ["unavailable", "priced_at_sharp", null, true, true]);

    const ra = await read(a);
    expect("A inserted positive, import = current", [ra?.evStatus, ra?.evImportPct, ra?.evCurrentPct, ra?.evT20DoneAt], ["positive", 3.96, 3.96, null]);
    const rb = await read(b);
    expect("B inserted unavailable, T-20 skipped", [rb?.evStatus, rb?.evT20DoneAt !== null], ["unavailable", true]);
    const re = await read(e);
    expect("E inserted unavailable with the import's reason", [re?.evStatus, re?.evUnavailableReason], ["unavailable", "insufficient_books"]);
    const rc = await read(c);
    expect("C (prop) has no EV even with an import number", [rc?.evStatus, rc?.evImportPct], [null, null]);

    // ---- the per-minute query ----
    const slots = (await readDueSlots(now)).filter((s) => [t20Time, t2Time, at(10), offsetTime].some((t) => t.getTime() === s.gameTime.getTime()));
    expect("due slots: A's, B's and E's start, not D's", slots.map((s) => [s.sportName, s.gameTime.toISOString()]).sort(), [["NHL", t2Time.toISOString()], ["NHL", t20Time.toISOString()], ["NHL", offsetTime.toISOString()]].sort());
    const quiet = (await readDueSlots(at(-30))).filter((s) => [t20Time, t2Time, at(10)].some((t) => t.getTime() === s.gameTime.getTime()));
    expect("30 min earlier: nothing due", quiet.length, 0);

    // ---- a run ----
    const summary = await runEvChecks(now);
    const mine = fetches.served.filter((u) => u.hostname.endsWith("the-odds-api.com"));
    expect("one Odds API request for the sport", mine.length, 1);
    expect("only h2h requested", mine[0]?.searchParams.get("markets"), "h2h");
    expect("no unexpected requests", fetches.unexpected, []);
    expect("run summary ok", summary.sports.find((s) => s.sportKey === "icehockey_nhl")?.result, "ok");
    const ra2 = await read(a);
    expect("A at T-20: still + vs Pinnacle -> confirmed, pinnacle, no closing number", [ra2?.evStatus, ra2?.evSource, ra2?.evSharpOdds, ra2?.evClosePct, ra2?.evT20DoneAt !== null, ra2?.evT2DoneAt], ["confirmed", "pinnacle", -180, null, true, null]);
    const rb2 = await read(b);
    expect("B at T-2: positive, closing = current, locked", [rb2?.evStatus, rb2?.evClosePct === rb2?.evCurrentPct && typeof rb2?.evClosePct === "number", rb2?.evT2DoneAt !== null], ["positive", true, true]);
    const re2 = await read(e);
    expect("E (API start +10 min) priced at T-20, reason cleared", [re2?.evStatus, re2?.evSource, re2?.evUnavailableReason], ["positive", "pinnacle", null]);
    const nhl = summary.sports.find((s) => s.sportKey === "icehockey_nhl");
    expect("per-sport summary: due / events / priced", [nhl?.picks, nhl?.games, nhl?.priced], [3, 3, 3]);
    const rd = await read(d);
    expect("D untouched (T-20 skipped at insert, never claimed)", [rd?.evStatus, rd?.evT20DoneAt !== null, rd?.evCurrentPct], ["unavailable", true, null]);

    // ---- a second run in the same minute claims nothing and buys nothing ----
    const before = fetches.served.length;
    const again = await runEvChecks(now);
    expect("second run claims nothing", again.claimed, 0);
    expect("and makes no request", fetches.served.length, before);

    // ---- a failed request gives the claim back ----
    const failTime = at(21.5);
    schedule.push({ home: "Vancouver Canucks", away: "Calgary Flames", at: failTime });
    const f = await createPicksWithEntitlementCheck(user.id, [
      { ...base, homeTeam: "Vancouver Canucks", awayTeam: "Calgary Flames", betType: "MONEYLINE", betDetail: "Canucks ML", odds: 120, pickedSide: "HOME", gameTime: failTime },
    ]);
    if (!f.allowed) throw new Error("insert refused");
    pickIds.push(f.created[0].id);
    oddsStatus = 503;
    const failed = await runEvChecks(now);
    oddsStatus = 200;
    expect("503 -> released", failed.sports.find((s) => s.sportKey === "icehockey_nhl")?.result, "fetch_failed (released)");
    expect("claim given back (T-20 still to do)", (await read(f.created[0].id))?.evT20DoneAt, null);

    // ---- Pinnacle alternate lines: two spread picks at -3.5 while the main spread is -2.5 (only Pinnacle listed, so no
    // consensus) -> line_mismatch -> one per-event alt call each, but a budget of 1 call this run ----
    {
      const altTimes = [at(61), at(61.5)];
      const altGames = [
        { home: "Florida Panthers", away: "Tampa Bay Lightning" },
        { home: "Ottawa Senators", away: "Montreal Canadiens" },
      ];
      altGames.forEach((g, i) => schedule.push({ ...g, at: altTimes[i] }));
      const ins = await createPicksWithEntitlementCheck(
        user.id,
        altGames.map((g, i) => ({ ...base, homeTeam: g.home, awayTeam: g.away, betType: "SPREAD" as const, betDetail: g.home + " -3.5", line: -3.5, odds: -105, pickedSide: "HOME" as const, gameTime: altTimes[i] }))
      );
      if (!ins.allowed) throw new Error("insert refused");
      const altIds = ins.created.map((c) => c.id);
      pickIds.push(...altIds);
      const servedBefore = fetches.served.length;
      // As of 40 min from t0: both games are inside the T-20 window (18-22 min out).
      const altRun = await runEvChecks(at(40), 1);
      const served = fetches.served.slice(servedBefore).filter((u) => u.hostname.endsWith("the-odds-api.com"));
      const altCalls = served.filter((u) => u.pathname.includes("/events/"));
      expect("alt run: one main request + one alt call (budget 1)", [served.length, altCalls.length], [2, 1]);
      expect("alt call: Pinnacle only, alternate_spreads only", [altCalls[0]?.searchParams.get("bookmakers"), altCalls[0]?.searchParams.get("markets")], ["pinnacle", "alternate_spreads"]);
      const nhlAlt = altRun.sports.find((x) => x.sportKey === "icehockey_nhl");
      expect("summary: alt calls / priced / budget-skipped", nhlAlt?.alt, { calls: 1, priced: 1, budgetSkipped: 1 });
      const rows = await Promise.all(altIds.map((id) => prisma.pick.findUnique({ where: { id }, select: { evSource: true, evUnavailableReason: true, evSharpOdds: true, evSharpLine: true, evCurrentPct: true } })));
      const pricedRows = rows.filter((r) => r?.evSource === "pinnacle_alt");
      const leftRows = rows.filter((r) => r?.evSource !== "pinnacle_alt");
      expect("one pick priced from the alternate line (+110 / -130 at -3.5)", pricedRows.map((r) => [r?.evSharpOdds, r?.evSharpLine, r?.evUnavailableReason, typeof r?.evCurrentPct]), [[110, -3.5, null, "number"]]);
      expect("the budget-skipped one stays line_mismatch at Pinnacle's -2.5", leftRows.map((r) => [r?.evSource, r?.evUnavailableReason, r?.evSharpLine]), [[null, "line_mismatch", -2.5]]);
      const altUsage = await prisma.oddsApiUsageLog.count({ where: { caller: "ev-check-alt", id: { notIn: [...usageIdsBefore] } } });
      expect("alt call logged under its own caller", altUsage, 1);
    }

    // ---- nothing is written to a game that has started ----
    const startedTime = new Date(Date.now() - 10_000);
    schedule.push({ home: "Seattle Kraken", away: "Utah Mammoth", at: startedTime });
    const g = await createPicksWithEntitlementCheck(user.id, [
      { ...base, homeTeam: "Seattle Kraken", awayTeam: "Utah Mammoth", betType: "MONEYLINE", betDetail: "Kraken ML", odds: 120, pickedSide: "HOME", gameTime: new Date(Date.now() + 3600_000) },
    ]);
    if (!g.allowed) throw new Error("insert refused");
    const gid = g.created[0].id;
    pickIds.push(gid);
    // Move its start to 10 s ago (as if the run were late), then run as of 2 minutes before.
    await prisma.pick.updateMany({ where: { id: gid }, data: { gameTime: startedTime } });
    await runEvChecks(new Date(startedTime.getTime() - 110_000));
    const rg = await read(gid);
    expect("started game: claimed (stamped) but no EV written", [rg?.evT2DoneAt !== null, rg?.evStatus, rg?.evCurrentPct, rg?.evClosePct], [true, "unavailable", null, null]);
  } finally {
    for (const id of pickIds) await prisma.pick.deleteMany({ where: { id } });
    const usage = await prisma.oddsApiUsageLog.findMany({ where: { caller: { in: EV_CALLERS } }, select: { id: true } });
    for (const r of usage) if (!usageIdsBefore.has(r.id)) await prisma.oddsApiUsageLog.deleteMany({ where: { id: r.id } });
    await prisma.capper.deleteMany({ where: { id: capper.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
    if (createdSport) await prisma.sport.deleteMany({ where: { id: sport.id } });
    await prisma.$disconnect();
  }
}

main()
  .then(() => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nALL PASS");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
