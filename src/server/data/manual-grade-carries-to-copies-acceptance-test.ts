// A MANUAL grade or cancel of an original pick (updatePickStatus: the pending-triage screen, the status buttons,
// the /picks ledger menu) carries to its recipient copies that are still PENDING (carryManualGradeToCopies):
//   1. manual cancel -> pending copies CANCELLED, with the manual-grade fields (fuzzy flag cleared, gradedAt
//      stamped, grade-failure row cleared) and the recipients' ids returned for cache invalidation;
//   2. manual grade (LOSS) -> pending copies LOSS;
//   3. copies already graded are not touched, nor copies of another pick, nor other users' picks;
//   4. automatic grading (gradePickPool, the cron / page-load path) does not carry: copies stay PENDING
//      and pick_recipients is never read;
//   5. a manual grade of a copy, or a reset to PENDING, carries nothing and reads nothing extra.
//
// Pure: the prisma singleton's methods are swapped for in-memory fakes over one table. Run with:
//   npx tsx src/server/data/manual-grade-carries-to-copies-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { GameResult } from "@prisma/client";
import { updatePickStatus } from "@/server/data/picks";
import { gradePickPool } from "@/server/data/grading";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

function patch(path: string, fn: unknown) {
  const [model, method] = path.includes(".") ? path.split(".") : [null, path];
  const target = (model ? (prisma as unknown as Record<string, Record<string, unknown>>)[model] : prisma) as Record<string, unknown>;
  target[method] = fn;
}

const SPORT_KEY = "baseball_mlb";
const SPORT_NAME = "MLB";
const T = new Date("2026-06-01T23:00:00Z");
const OLD = new Date("2026-06-02T09:00:00Z");

type Row = {
  id: string;
  userId: string;
  status: string;
  isRecipientCopy: boolean;
  sourcePickId: string | null;
  gradedAt: Date | null;
  gradedViaFuzzyMatch: boolean | null;
  betType: string;
  period: string;
  betDetail: string | null;
  line: number | null;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  pickedSide: string | null;
};
const row = (id: string, userId: string, over: Partial<Row> = {}): Row => ({
  id,
  userId,
  status: "PENDING",
  isRecipientCopy: false,
  sourcePickId: null,
  gradedAt: null,
  gradedViaFuzzyMatch: null,
  betType: "MONEYLINE",
  period: "FULL_GAME",
  betDetail: "Yankees ML",
  line: null,
  homeTeam: "Yankees",
  awayTeam: "Red Sox",
  gameTime: T,
  pickedSide: "HOME",
  ...over,
});
const copy = (id: string, userId: string, sourcePickId: string, over: Partial<Row> = {}) =>
  row(id, userId, { isRecipientCopy: true, sourcePickId, ...over });

// In-memory table + the fakes. Only the where shapes these code paths use are understood; anything else throws.
let table: Row[] = [];
let recipients: { sourceUserId: string; recipientUserId: string }[] = [];
let failureRows = new Set<string>();
let recipientReads = 0;
let copyReads: { where: Record<string, unknown>; select: unknown }[] = [];

type In = { in: string[] };
const isIn = (v: unknown): v is In => typeof v === "object" && v !== null && "in" in v;
function matches(r: Row, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    const cell = (r as unknown as Record<string, unknown>)[k];
    if (isIn(v)) {
      if (!v.in.includes(cell as string)) return false;
    } else if (typeof v === "object" && v !== null) {
      throw new Error("unsupported where for " + k + ": " + JSON.stringify(v));
    } else if (cell !== v) return false;
  }
  return true;
}

function install() {
  recipientReads = 0;
  copyReads = [];
  patch("pick.findFirst", async ({ where }: { where: Record<string, unknown> }) => table.find((r) => matches(r, where)) ?? null);
  patch("pick.update", async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
    const r = table.find((x) => x.id === where.id)!;
    Object.assign(r, data);
    return { ...r };
  });
  patch("pick.findMany", async ({ where, select }: { where: Record<string, unknown>; select: unknown }) => {
    copyReads.push({ where, select });
    return table.filter((r) => matches(r, where)).map((r) => ({ id: r.id, userId: r.userId }));
  });
  patch("pick.updateMany", async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
    const hit = table.filter((r) => matches(r, where));
    for (const r of hit) Object.assign(r, data);
    return { count: hit.length };
  });
  patch("pickRecipient.findMany", async ({ where }: { where: { sourceUserId: string } }) => {
    recipientReads++;
    return recipients.filter((r) => r.sourceUserId === where.sourceUserId).map((r) => ({ recipientUserId: r.recipientUserId }));
  });
  // clearGradeFailures: DELETE ... WHERE "pickId" = ANY($1) - the one bound value is the id list.
  patch("$executeRaw", async (sql: { values: unknown[] }) => {
    const ids = sql.values[0] as string[];
    let n = 0;
    for (const id of ids) if (failureRows.delete(id)) n++;
    return n;
  });
}

function seed() {
  // src-user's original "o1" has copies at r1 (x2: two capper names), r2 (already graded WIN) and r3 (another
  // pick's copy). r9 is not a recipient of src-user (a stray copy row: never read).
  table = [
    row("o1", "src-user"),
    row("o2", "src-user"),
    copy("c1", "r1", "o1"),
    copy("c1b", "r1", "o1"),
    copy("c2", "r2", "o1", { status: "WIN", gradedAt: OLD, gradedViaFuzzyMatch: true }),
    copy("c3", "r3", "o2"),
    copy("c9", "r9", "o1"),
    row("u1", "r1"),
  ];
  recipients = [
    { sourceUserId: "src-user", recipientUserId: "r1" },
    { sourceUserId: "src-user", recipientUserId: "r2" },
    { sourceUserId: "src-user", recipientUserId: "r3" },
  ];
  failureRows = new Set(["o1", "c1", "c1b", "c3"]);
}
const st = (id: string) => table.find((r) => r.id === id)!;
const view = (id: string) => {
  const r = st(id);
  return { status: r.status, fz: r.gradedViaFuzzyMatch, stamped: r.gradedAt instanceof Date && r.gradedAt.getTime() > OLD.getTime() };
};

async function main() {
  // ---- 1. Manual cancel carries to pending copies ----
  {
    seed();
    install();
    const out = await updatePickStatus("src-user", "o1", "CANCELLED");
    expect("cancel: the original is CANCELLED", st("o1").status, "CANCELLED");
    expect("cancel: both pending copies at r1 are CANCELLED with the manual-grade fields", [view("c1"), view("c1b")], [
      { status: "CANCELLED", fz: false, stamped: true },
      { status: "CANCELLED", fz: false, stamped: true },
    ]);
    expect("cancel: the copies' grade-failure rows are cleared, another pick's is kept", [...failureRows], ["c3"]);
    expect("cancel: returns the recipients whose copies changed", out.copyUserIds, ["r1"]);
    expect("cancel: one pick_recipients read", recipientReads, 1);
    expect(
      "cancel: the copy read is the recipient set's PENDING copies of this pick, id + userId only",
      copyReads[0],
      { where: { userId: { in: ["r1", "r2", "r3"] }, status: "PENDING", isRecipientCopy: true, sourcePickId: "o1" }, select: { id: true, userId: true } }
    );
  }

  // ---- 2. Manual grade carries to pending copies ----
  {
    seed();
    install();
    const out = await updatePickStatus("src-user", "o1", "LOSS");
    expect("grade: the original is LOSS", st("o1").status, "LOSS");
    expect("grade: both pending copies are LOSS with the manual-grade fields", [view("c1"), view("c1b")], [
      { status: "LOSS", fz: false, stamped: true },
      { status: "LOSS", fz: false, stamped: true },
    ]);
    expect("grade: returns r1", out.copyUserIds, ["r1"]);
  }

  // ---- 3. Already-graded copies (and everything else) are not touched ----
  {
    seed();
    install();
    await updatePickStatus("src-user", "o1", "PUSH");
    const c2 = st("c2");
    expect("graded copy keeps its status, gradedAt and fuzzy flag", [c2.status, c2.gradedAt?.toISOString(), c2.gradedViaFuzzyMatch], ["WIN", OLD.toISOString(), true]);
    expect("another pick's copy stays PENDING", st("c3").status, "PENDING");
    expect("a copy at a user who isn't a recipient is never read or written", st("c9").status, "PENDING");
    expect("the recipient's own pick stays PENDING", st("u1").status, "PENDING");
    expect("the other original stays PENDING", st("o2").status, "PENDING");

    // A copy graded between the read and the write: the PENDING guard skips it, nothing is returned.
    seed();
    install();
    const realFindMany = (prisma.pick as unknown as Record<string, unknown>).findMany as (a: never) => Promise<{ id: string }[]>;
    patch("pick.findMany", async (args: never) => {
      const rows = await realFindMany(args);
      for (const r of table) if (r.isRecipientCopy && r.sourcePickId === "o1" && r.userId === "r1") r.status = "WIN";
      return rows;
    });
    const raced = await updatePickStatus("src-user", "o1", "LOSS");
    expect("race: a copy graded meanwhile keeps its grade", [st("c1").status, st("c1b").status], ["WIN", "WIN"]);
    expect("race: no recipient reported changed", raced.copyUserIds, []);
  }

  // ---- 4. Automatic grading does not carry ----
  {
    seed();
    install();
    const game = {
      id: "gr-1", sportKey: SPORT_KEY, externalId: "ext-1", homeTeam: "Yankees", awayTeam: "Red Sox", homeScore: 5, awayScore: 3,
      firstFiveHomeScore: null, firstFiveAwayScore: null, firstInningHomeScore: null, firstInningAwayScore: null, gameDate: T,
    } as unknown as GameResult;
    patch("gameResult.findMany", async () => [game]);
    const orig = st("o1");
    const res = await gradePickPool([{ ...orig } as never], SPORT_KEY, SPORT_NAME);
    expect("cron: the original grades WIN", [res.graded, st("o1").status], [1, "WIN"]);
    expect("cron: its pending copies stay PENDING", [st("c1").status, st("c1b").status], ["PENDING", "PENDING"]);
    expect("cron: pick_recipients is never read", recipientReads, 0);
  }

  // ---- 5. A copy graded by hand, or a reset to PENDING, carries nothing ----
  {
    seed();
    install();
    const own = await updatePickStatus("r1", "c1", "LOSS");
    expect("copy graded by hand: only that copy changes", [st("c1").status, st("c1b").status, st("o1").status], ["LOSS", "PENDING", "PENDING"]);
    expect("copy graded by hand: no extra reads", [recipientReads, copyReads.length, own.copyUserIds], [0, 0, []]);

    seed();
    install();
    st("o1").status = "WIN";
    const back = await updatePickStatus("src-user", "o1", "PENDING");
    expect("reset to PENDING: no carry, no extra reads", [recipientReads, copyReads.length, back.copyUserIds], [0, 0, []]);

    // A source with no recipients: one tiny read, no copy read.
    seed();
    install();
    recipients = [];
    await updatePickStatus("src-user", "o1", "CANCELLED");
    expect("no recipients: one pick_recipients read, no copy read", [recipientReads, copyReads.length], [1, 0]);
  }

  if (failures > 0) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log("\nAll passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
