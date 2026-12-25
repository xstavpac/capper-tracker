// Private-client live reads on the dashboard, /cappers, the capper page and charts (PR 3): a client reads the source's
// scoreboard rows and picks from their window plus their own, and a member's statements are byte-for-byte unchanged.
// Part A is pure; part B runs against a database when DATABASE_URL is set, SKIP otherwise.
//   node --require ./scripts/server-only-stub.cjs --import tsx src/server/data/viewer-scope-dashboard-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownScope, scoreboardScopeSql, rosterCteSql, type ViewerScope } from "@/server/data/viewer-scope";
import { buildDashboardBundleQuery } from "@/server/data/dashboard-summary";
import { buildCappersPageQuery } from "@/server/data/cappers-page-aggregates";
import { buildCapperPanelsQuery } from "@/server/data/capper-panels";
import { buildCapperDetailBundleQuery } from "@/server/data/capper-detail";
import { scoreboardWindowTotalsSelect } from "@/server/data/scoreboard-fragments";
import { parseCappersParams } from "@/lib/cappers-page-params";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const NOW = new Date("2026-12-22T18:00:00.000Z");
const FROM = new Date("2026-11-21T05:00:00.000Z"); // Eastern midnight of Nov 21
const client: ViewerScope = { viewerId: "CLIENT", shared: { sourceUserId: "SRC", from: FROM } };

// ---------------------------------------------------------------- A. members' statements are unchanged
{
  check("dashboard: an own scope sends the same statement", buildDashboardBundleQuery("U1", NOW).text === buildDashboardBundleQuery("U1", NOW, ownScope("U1")).text);
  const q = { userId: "U1", ...parseCappersParams({}, ["NBA"]), now: NOW };
  check("/cappers: an own scope sends the same statement", buildCappersPageQuery(q).text === buildCappersPageQuery({ ...q, viewer: ownScope("U1") }).text);
  const ql = { ...q, league: "NBA", fav: true, sort: "last20" as const };
  check("/cappers (league, favorites, last 20): same statement", buildCappersPageQuery(ql).text === buildCappersPageQuery({ ...ql, viewer: ownScope("U1") }).text);
  check("dashboard panels: an own scope sends the same statement", buildCapperPanelsQuery("U1", NOW).text === buildCapperPanelsQuery("U1", NOW, undefined, ownScope("U1")).text);
  const p = { window: "ALL" as const, categoryWindow: "ALL" as const };
  check("capper page: an own scope sends the same statement", buildCapperDetailBundleQuery("U1", "C1", p, NOW).text === buildCapperDetailBundleQuery("U1", "C1", p, NOW, undefined, [], ownScope("U1")).text);
  check("scoreboard own scope is the old condition", scoreboardScopeSql(ownScope("U1")).text === `c."userId" = $1`);
  check("roster own scope is the old CTE", rosterCteSql(ownScope("U1")).text === `SELECT id, name, "colorTag", "isFavorite" FROM cappers WHERE "userId" = $1 AND NOT "isTest"`);
}

// ---------------------------------------------------------------- A. a client's statements
{
  const sb = scoreboardScopeSql(client);
  check("client scoreboard rows: own OR the source's from historyFrom's day", sb.text.includes(`c."day" >= `) && sb.values.includes("SRC") && sb.values.includes("2026-11-21"));
  const t = scoreboardWindowTotalsSelect({ userId: "CLIENT", viewer: client, pooled: true });
  check("client totals: the picks edges skip copies too", t.text.includes(`NOT p."isRecipientCopy"`));
  const r = rosterCteSql(client);
  check("client roster: the source's colour tags and favorites are not the client's", r.text.includes(`(CASE WHEN cappers."userId" = `) && r.text.includes(`THEN "isFavorite" ELSE EXISTS (`));
  check("client roster: source test cappers left out", r.text.includes(`NOT cappers."isTest"`));
  const d = buildDashboardBundleQuery("CLIENT", NOW, client);
  check("client dashboard: reads the source", d.values.includes("SRC"));
  const panels = buildCapperPanelsQuery("CLIENT", NOW, undefined, client);
  check("client panels: reads the source", panels.values.includes("SRC"));
}

// ---------------------------------------------------------------- A. pages and caches
{
  const page = read("src/app/(app)/cappers/[capperId]/page.tsx");
  check("capper page: opens through the viewer's scope", page.includes("getViewableCapper(viewer, params.capperId)"));
  check("capper page: a source capper offers no edit or merge", page.includes("{!capper.shared && (") && page.includes("{!capper.shared && <StoredMergeResultNotice"));
  const cappers = read("src/server/data/cappers.ts");
  check("a source capper's notes and colour are not shown", cappers.includes("notes: null, colorTag: null, isFavorite: starred !== null, shared: true"));
  check("/cappers passes the viewer", read("src/app/(app)/cappers/(list)/page.tsx").includes("viewer,"));
  check("panel dropdown passes the viewer and keys by scope", read("src/app/api/cappers/panel/route.ts").includes("getPanelRows({ userId, viewer,"));
  for (const f of ["dashboard-summary.ts", "capper-panels.ts", "cappers-page-aggregates.ts", "capper-detail.ts", "pick-aggregates-cappers-adapter.ts", "heavy-consensus.ts"]) {
    check(`${f}: a client's cache entry has its own key`, read(`src/server/data/${f}`).includes("scopeKeyPart("));
  }
  check("comparison reads through the viewer's scope", read("src/server/data/capper-comparison.ts").includes("getViewableCapper(viewer, capperId)"));
}

// ---------------------------------------------------------------- B. database
async function partB() {
  if (!process.env.DATABASE_URL) {
    console.log("SKIP: part B (no DATABASE_URL)");
    return;
  }
  const { prisma } = await import("@/lib/prisma");
  const { computeDashboardSummary } = await import("@/server/data/dashboard-summary");
  const { getCappersPageData } = await import("@/server/data/cappers-page-aggregates");
  const { computeCapperPanels } = await import("@/server/data/capper-panels");
  const { getCapperPageData } = await import("@/server/data/capper-detail");
  const { getViewableCapper } = await import("@/server/data/cappers");
  const tag = `vsd${Date.now().toString(36)}`;
  const ids = { src: `${tag}_src`, cli: `${tag}_cli`, other: `${tag}_oth` };
  const cap = { a: `${tag}_a`, t: `${tag}_t`, z: `${tag}_z` };
  const now = new Date();
  const from = new Date(now.getTime() - 20 * 86_400_000);
  // An Eastern midnight, as getViewerScope makes it (historyFrom's start).
  const { easternDateKey, easternDayStart } = await import("@/lib/dates");
  const start = easternDayStart(easternDateKey(from));
  const viewer: ViewerScope = { viewerId: ids.cli, shared: { sourceUserId: ids.src, from: start } };
  const day = (n: number) => new Date(start.getTime() + n * 86_400_000 + 18 * 3600_000);
  try {
    for (const id of Object.values(ids)) await prisma.user.create({ data: { id, supabaseId: `${id}_sb`, email: `${id}@example.test` } });
    const sport = await prisma.sport.upsert({ where: { name: "NBA" }, update: {}, create: { name: "NBA" } });
    await prisma.capper.create({ data: { id: cap.a, userId: ids.src, name: "Zack", source: "TELEGRAM", notes: "source's own note", colorTag: "#ff0000" } });
    await prisma.capper.create({ data: { id: cap.t, userId: ids.src, name: "Test capper", source: "TELEGRAM", isTest: true } });
    await prisma.capper.create({ data: { id: cap.z, userId: ids.cli, name: "zack", source: "TELEGRAM" } });
    let n = 0;
    const pick = (userId: string, capperId: string, gameTime: Date, status: "WIN" | "LOSS") =>
      prisma.pick.create({
        data: {
          id: `${tag}_p${n++}`,
          userId,
          capperId,
          sportId: sport.id,
          homeTeam: "A",
          awayTeam: "B",
          betType: "MONEYLINE",
          odds: -110,
          units: 1,
          gameTime,
          datePosted: new Date(gameTime.getTime() - 3600_000),
          status,
          gradedAt: new Date(gameTime.getTime() + 3 * 3600_000),
        },
      });
    await pick(ids.src, cap.a, day(-2), "WIN"); // before the client's window
    await pick(ids.src, cap.a, day(1), "WIN");
    await pick(ids.src, cap.a, day(2), "LOSS");
    await pick(ids.src, cap.t, day(3), "WIN"); // a test capper's pick: counted in totals, not on the roster
    await pick(ids.cli, cap.z, day(4), "WIN"); // the client's own

    const mine = await computeDashboardSummary(ids.src, now);
    check("B: the source's dashboard is its whole history", mine.totalPicks === 4 && mine.overall.wins === 3 && mine.overall.losses === 1, JSON.stringify(mine.overall));
    const theirs = await computeDashboardSummary(ids.cli, now, viewer);
    check("B: the client's dashboard is the source's window plus their own", theirs.totalPicks === 4 && theirs.overall.wins === 3 && theirs.overall.losses === 1, JSON.stringify({ t: theirs.totalPicks, o: theirs.overall }));
    const ownOnly = await computeDashboardSummary(ids.cli, now);
    check("B: without the switch the client sees only their own", ownOnly.totalPicks === 1);
    check("B: client recent picks label their same-name capper", theirs.recentPicks.some((r) => r.capperName === "zack (mine)") && theirs.recentPicks.some((r) => r.capperName === "Zack"));

    const page = await getCappersPageData({ userId: ids.cli, viewer, ...parseCappersParams({}, ["NBA"]), min: 0, now });
    check("B: /cappers lists the source's capper and the client's own, no test capper", page.capperCount === 2, String(page.capperCount));
    const names = page.rows.map((r) => r.name).sort();
    check("B: /cappers names", JSON.stringify(names) === JSON.stringify(["Zack", "zack (mine)"]), JSON.stringify(names));
    const zack = page.rows.find((r) => r.capperId === cap.a);
    check("B: the source capper's record is only the client's window", zack?.stats.wins === 1 && zack?.stats.losses === 1, JSON.stringify(zack?.stats));
    check("B: the source's favorite / colour are not the client's", zack?.isFavorite === false && zack?.colorTag === null);

    const panels = await computeCapperPanels(ids.cli, now, undefined, viewer);
    check("B: dashboard panels run for a client", Array.isArray(panels.hottest) && Array.isArray(panels.bestLast20));

    const detail = await getCapperPageData(ids.cli, cap.a, { window: "ALL", recentLimit: 10 }, now, viewer);
    check("B: the source capper's page for a client starts at their window", detail.summary.wins === 1 && detail.summary.losses === 1 && detail.recentPicks.length === 2, JSON.stringify(detail.summary));

    const shared = await getViewableCapper(viewer, cap.a);
    check("B: a source capper opens read-only, without its notes or colour", shared?.shared === true && shared.notes === null && shared.colorTag === null);
    check("B: a source test capper does not open", (await getViewableCapper(viewer, cap.t)) === null);
    check("B: the client's own capper opens with its label", (await getViewableCapper(viewer, cap.z))?.name === "zack (mine)");
    check("B: another user cannot open the source's capper", (await getViewableCapper(ownScope(ids.other), cap.a)) === null);
    check("B: a member opens their own capper as before", (await getViewableCapper(ownScope(ids.src), cap.a))?.notes === "source's own note");
  } finally {
    await prisma.pick.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await prisma.$executeRawUnsafe(`DELETE FROM capper_day_records WHERE "userId" = ANY($1)`, Object.values(ids));
    await prisma.capper.deleteMany({ where: { userId: { in: Object.values(ids) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await prisma.$disconnect();
  }
}

partB()
  .catch((err) => {
    console.log("FAIL: part B threw", err);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
