// Proof for sent-parlay-grading.ts: My Parlays' lineAdjusted and Hybrid legs graded in the grade-picks cron.
//   - which legs it reads (PENDING, own-graded only, this sport, started, in the lookback) and which columns;
//   - a leg sent at another line grades at the SENT line, not its pick's;
//   - Hybrid ML / spread / total legs grade by their stored side and line;
//   - a leg with no final stays PENDING; a fuzzy match (the teams listed the other way round) grades by team;
//   - writes are gated on PENDING; an adjusted prop's text is read at the sent line;
//   - gradeSportRun runs it as a fifth pass on the SAME pool read.
// Pure: the prisma singleton's methods are swapped for spies, so no database is touched. Run with:
//   npx tsx src/server/data/sent-parlay-grading-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import { dueSentLegsWhere, gradeSentLegPool, readDueSentLegs, SENT_LEG_GRADING_SELECT, type DueSentLeg } from "@/server/data/sent-parlay-grading";
import { gradeSportRun } from "@/server/data/grading-run";
import { loadCandidatePool, matchAgainstPool } from "@/server/data/grading";
import { textAtLine } from "@/lib/parlay/exposure";
import { marketTicketLeg } from "@/lib/parlay/my-parlays";
import { fakeGameResultFindMany, type GameResultRead } from "@/server/data/__fixtures__/fake-game-result-reads";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}

const originals: Record<string, unknown> = {};
function patch(path: string, fn: unknown) {
  // "model.method", or a client method such as "$queryRaw".
  const [model, method] = path.includes(".") ? path.split(".") : [null, path];
  const client = prisma as unknown as Record<string, Record<string, unknown>>;
  const target = model ? client[model] : (client as unknown as Record<string, unknown>);
  originals[path] ??= target[method];
  target[method] = fn;
}

const NFL_KEY = "americanfootball_nfl";
const KICK = new Date(Date.now() - 24 * 3600_000);
const BEARS = "Chicago Bears";
const PACKERS = "Green Bay Packers";
// Bears 24, Packers 20 at Chicago: Bears by 4, total 44.
const FINAL = {
  id: "gr-1", sportKey: NFL_KEY, externalId: "ext-1", homeTeam: BEARS, awayTeam: PACKERS, homeScore: 24, awayScore: 20,
  firstFiveHomeScore: null, firstFiveAwayScore: null, firstInningHomeScore: null, firstInningAwayScore: null, gameDate: KICK, createdAt: KICK, gameNumber: null,
};

const leg = (id: string, o: Partial<DueSentLeg>): DueSentLeg => ({
  id, gameTime: KICK, homeTeam: BEARS, awayTeam: PACKERS, leagueName: "NFL", betType: "SPREAD", period: "FULL_GAME", betDetail: null, line: null,
  lineAdjusted: false, pickedSide: null, playerName: null, propMarket: null, ...o,
});

async function main() {
  // ---- 1. The read ----
  {
    const now = new Date("2026-12-02T12:00:00Z");
    const w = dueSentLegsWhere("NFL", now);
    check("where: PENDING, the sport, own-graded only", [w.status, w.leagueName, w.OR], ["PENDING", "NFL", [{ pickId: null }, { lineAdjusted: true }]]);
    check("where: started (<= now), inside the lookback", [w.gameTime.lte.toISOString(), w.gameTime.gte < now], [now.toISOString(), true]);
    let args: { select: Record<string, boolean>; take: number; orderBy: unknown } | null = null;
    patch("sentParlayLeg.findMany", async (a: typeof args) => {
      args = a;
      return [leg("a", {}), leg("b", {}), leg("c", {})];
    });
    const r = await readDueSentLegs("NFL", 2);
    check("cap: takes max + 1, processes max, says more remain", [args!.take, r.toProcess.map((l) => l.id), r.remaining], [3, ["a", "b"], 1]);
    check("select: only the grading columns (no ids of picks or tickets)", Object.keys(args!.select).sort(), Object.keys(SENT_LEG_GRADING_SELECT).sort());
    check("oldest first", args!.orderBy, { gameTime: "asc" });
  }

  // ---- 2. Grading against a final ----
  const writes: { where: { id: string; status: string }; data: { status: string } }[] = [];
  let writeCount = 1;
  patch("sentParlayLeg.updateMany", async (a: (typeof writes)[number]) => {
    writes.push(a);
    return { count: writeCount };
  });
  const reads: GameResultRead[] = [];
  patch("gameResult.findMany", fakeGameResultFindMany(() => [FINAL], reads));
  {
    const legs = [
      // The pick said Bears -3.5 (wins by 4); it was sent at -4.5: that loses.
      leg("adj", { betType: "SPREAD", betDetail: "Bears -3.5", line: -4.5, lineAdjusted: true, pickedSide: "HOME" }),
      leg("h-ml", { betType: "MONEYLINE", betDetail: `${PACKERS} ML`, pickedSide: "AWAY" }),
      leg("h-sp", { betType: "SPREAD", betDetail: `${PACKERS} +4.5`, line: 4.5, pickedSide: "AWAY" }),
      leg("h-tot", { betType: "TOTAL", betDetail: "Over 43.5", line: 43.5 }),
      leg("h-under", { betType: "TOTAL", betDetail: "Under 43.5", line: 43.5 }),
      // No final for this game.
      leg("nogame", { homeTeam: "Detroit Lions", awayTeam: "Minnesota Vikings", betType: "MONEYLINE", betDetail: "Detroit Lions ML", pickedSide: "HOME" }),
    ];
    const r = await gradeSentLegPool(legs, NFL_KEY, "NFL");
    const by = Object.fromEntries(writes.map((w) => [w.where.id, w.data.status]));
    check("adjusted spread grades at the SENT line (-4.5 loses; the pick's -3.5 would win)", by.adj, "LOSS");
    check("Hybrid ML by its side", by["h-ml"], "LOSS");
    check("Hybrid spread +4.5 covers a 4-point loss", by["h-sp"], "WIN");
    check("Hybrid totals at 44", [by["h-tot"], by["h-under"]], ["WIN", "LOSS"]);
    check("no final: not written", "nogame" in by, false);
    check("counts", r, { graded: 5, notMatched: 1 });
    check("every write is gated on PENDING and sets only status", writes.every((w) => w.where.status === "PENDING" && Object.keys(w.data).join() === "status"), true);
    check("one pool read for the pass", reads.length, 1);
  }
  {
    // Graded already (or deleted with its ticket): the gated write matches nothing.
    writes.length = 0;
    writeCount = 0;
    const r = await gradeSentLegPool([leg("again", { betType: "TOTAL", betDetail: "Over 43.5", line: 43.5 })], NFL_KEY, "NFL");
    check("a leg no longer PENDING isn't counted", r, { graded: 0, notMatched: 1 });
    writeCount = 1;
  }
  {
    // A MARKET leg (a sportsbook line swapped in from the Swap modal) is stored with no pickId by marketTicketLeg and
    // graded here like a Hybrid leg: Packers ML loses, Bears -3.5 covers, Under 44.5 wins (Bears 24, Packers 20).
    writes.length = 0;
    const game = { eventId: "ev-1", leagueName: "NFL", homeTeam: BEARS, awayTeam: PACKERS, gameTime: KICK.toISOString() };
    const stored = [
      marketTicketLeg({ kind: "MARKET", ...game, bet: { market: "h2h", side: "away", point: null }, odds: 150 }),
      marketTicketLeg({ kind: "MARKET", ...game, bet: { market: "spreads", side: "home", point: -3.5 }, odds: -110 }),
      marketTicketLeg({ kind: "MARKET", ...game, bet: { market: "totals", side: "under", point: 44.5 }, odds: -110 }),
    ];
    check("MARKET legs are stored pickless (the due-leg read picks them up)", stored.map((s) => s.pickId), [null, null, null]);
    const due = stored.map((s, i) => leg("mkt-" + i, { betType: s.betType as DueSentLeg["betType"], betDetail: s.betDetail, line: s.line, pickedSide: s.pickedSide as DueSentLeg["pickedSide"] }));
    const r = await gradeSentLegPool(due, NFL_KEY, "NFL");
    const by = Object.fromEntries(writes.map((w) => [w.where.id, w.data.status]));
    check("MARKET legs graded from the final: Packers ML, Bears -3.5, Under 44.5", [by["mkt-0"], by["mkt-1"], by["mkt-2"]], ["LOSS", "WIN", "WIN"]);
    check("MARKET legs: counts", r, { graded: 3, notMatched: 0 });
  }
  {
    // The leg lists the teams the other way round (a neutral site): a fuzzy match, graded by team.
    writes.length = 0;
    const pool = await loadCandidatePool(NFL_KEY, [KICK.getTime()]);
    const off = leg("fuzzy", { betType: "MONEYLINE", betDetail: `${BEARS} ML`, homeTeam: PACKERS, awayTeam: BEARS, pickedSide: "AWAY" });
    const m = (await matchAgainstPool([off], pool)).get(off);
    check("the case really is a fuzzy match", m?.matchType, "fuzzy");
    const r = await gradeSentLegPool([off], NFL_KEY, "NFL", pool);
    check("reversed teams: Bears ML still wins (by team, not position)", [r, writes.map((w) => w.data.status)], [{ graded: 1, notMatched: 0 }, ["WIN"]]);
  }

  // ---- 3. An adjusted prop is read at its sent line ----
  const prop = { betType: "PLAYER_PROP", period: "FULL_GAME", leagueName: "NFL", betDetail: "Josh Allen Over 250.5 Passing Yards" };
  check("adjusted prop text at the sent line", textAtLine({ ...prop, line: 260.5, lineAdjusted: true }), "Josh Allen Over 260.5 Passing Yards");
  check("a prop at its own line keeps its text", textAtLine({ ...prop, line: 250.5, lineAdjusted: false }), prop.betDetail);

  // ---- 4. In the cron's per-sport run: a fifth pass on the same pool read ----
  {
    writes.length = 0;
    reads.length = 0;
    patch("sport.findUnique", async () => ({ id: "s1" }));
    patch("pick.findMany", async () => []);
    patch("$queryRaw", async () => []); // the due-pending read: none
    patch("leg.findMany", async () => []);
    const asked: unknown[] = [];
    patch("sentParlayLeg.findMany", async (a: { where: unknown }) => {
      asked.push(a.where);
      return [leg("cron-1", { betType: "MONEYLINE", betDetail: `${BEARS} ML`, pickedSide: "HOME" })];
    });
    const r = await gradeSportRun(NFL_KEY, "NFL");
    check("gradeSportRun grades the sent leg", [r.sentLegGrading, writes.map((w) => [w.where.id, w.data.status])], [{ graded: 1, notMatched: 0, remaining: 0 }, [["cron-1", "WIN"]]]);
    check("its read asks for NFL", (asked[0] as { leagueName: string }).leagueName, "NFL");
    check("one pool read for the whole sport-run", reads.length, 1);
    check("timing has the sent-leg phase", typeof r.timing.sentLegGradeMs, "number");
  }
  {
    // Nothing of its own to grade: no pool read is added for it.
    reads.length = 0;
    patch("sentParlayLeg.findMany", async () => []);
    const r = await gradeSportRun(NFL_KEY, "NFL");
    check("no due legs, nothing else due: no pool read at all", [r.sentLegGrading, reads.length], [{ graded: 0, notMatched: 0, remaining: 0 }, 0]);
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
