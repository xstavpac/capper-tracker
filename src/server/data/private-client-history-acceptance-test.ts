// Private clients as full members: the history copy, the gap rules and the wiring. Pure (no database): the SQL is
// checked as text, the rules as functions, the wiring by reading the source. Verified end to end against a throwaway
// local Postgres with every migration applied before merge (setup, idempotent re-run, pause / lapse / resume gap
// fills, remove, fan-out filter).
//
// Run with:
//   npx tsx --require ./scripts/server-only-stub.cjs src/server/data/private-client-history-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import {
  buildPickCopyBatchSql,
  legCopiedColumns,
  LEG_COPY_SET_COLUMNS,
  pickCopiedColumns,
  PICK_COPY_SET_COLUMNS,
} from "@/server/data/private-client-history";
import { CAPPER_INSERT_COLUMNS } from "@/server/data/capper-find-or-create";
import {
  copyGapFrom,
  copyingStoppedAt,
  historyCopyWindows,
  PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS,
  PRIVATE_CLIENT_GAP_MAX_DAYS,
} from "@/lib/private-client";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const DAY = 86400000;
const NOW = new Date("2026-12-19T01:00:00.000Z");

// ---- columns ----
const pickModel = Prisma.dmmf.datamodel.models.find((m) => m.name === "Pick")!;
const pickScalars = pickModel.fields.filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => f.dbName ?? f.name);
check("every Pick column is either set by the copy or copied", pickScalars.every((c) => (PICK_COPY_SET_COLUMNS as readonly string[]).includes(c) || pickCopiedColumns().includes(c)));
check("set + copied = all Pick columns, no extras", PICK_COPY_SET_COLUMNS.length + pickCopiedColumns().length === pickScalars.length);
for (const c of ["status", "gradedAt", "category", "categoryVersion", "uniqueKey", "gameTime", "datePosted", "odds", "units", "gradedViaFuzzyMatch"]) {
  check(`result / stamp column carried over: ${c}`, pickCopiedColumns().includes(c));
}
const legModel = Prisma.dmmf.datamodel.models.find((m) => m.name === "Leg")!;
const legScalars = legModel.fields.filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => f.dbName ?? f.name);
check("every Leg column is either set or copied", LEG_COPY_SET_COLUMNS.length + legCopiedColumns().length === legScalars.length);
check("leg status is carried over", legCopiedColumns().includes("status"));

// ---- the batch statement ----
const sql = buildPickCopyBatchSql({ sourceUserId: "SRC", targetUserId: "TGT", window: { lo: new Date(NOW.getTime() - DAY), hi: NOW } });
const text = sql.sql;
check("idempotent: ON CONFLICT on the one-copy-per-source index", text.includes(`ON CONFLICT ("userId", "sourcePickId") WHERE "sourcePickId" IS NOT NULL DO NOTHING`));
check("only the source's own picks (not copies it received)", text.includes(`NOT p."isRecipientCopy"`));
check("cancelled picks are not copied", text.includes(`p.status <> 'CANCELLED'`));
check("test cappers are not copied", text.includes(`NOT c."isTest"`));
check("copies are marked and linked", /gen_random_uuid\(\)::text, (\$\d+|\?), tc\.id, true, src\.id, now\(\), now\(\)/.test(text));
check("legs only for newly inserted MLP copies", text.includes(`JOIN ins ON l."pickId" = ins."sourcePickId"`) && text.includes(`ins."betType" = 'MLP'`));
check("source and target are bound parameters", sql.values.includes("SRC") && sql.values.includes("TGT"));
const insertList = /INSERT INTO picks \(([^)]*)\)/.exec(text)?.[1].split(",").length ?? 0;
check("insert column count = set + copied", insertList === PICK_COPY_SET_COLUMNS.length + pickCopiedColumns().length, String(insertList));
const open = buildPickCopyBatchSql({ sourceUserId: "SRC", targetUserId: "TGT", window: { lo: NOW, hi: null } }).sql;
check("last batch has no upper bound (upcoming pending picks)", !open.includes(`p."gameTime" <`) && open.includes(`p."gameTime" >=`));

// ---- batches ----
const from = new Date(NOW.getTime() - PRIVATE_CLIENT_DEFAULT_HISTORY_DAYS * DAY);
const windows = historyCopyWindows(from, NOW);
check("30 days -> 30 batches", windows.length === 30, String(windows.length));
check("batches are contiguous", windows.every((w, i) => i === 0 || w.lo.getTime() === windows[i - 1].hi!.getTime()));
check("first starts at from, last is open-ended", windows[0].lo.getTime() === from.getTime() && windows[windows.length - 1].hi === null);
check("a from in the future still gives one open batch", historyCopyWindows(new Date(NOW.getTime() + DAY), NOW).length === 1);

// ---- gap rules ----
const active = { status: "ACTIVE" as const, accessUntil: new Date(NOW.getTime() + 5 * DAY), pausedAt: null };
check("copying on: nothing stopped", copyingStoppedAt(active, NOW) === null);
const pausedAt = new Date(NOW.getTime() - 3 * DAY);
check("paused: stopped at the pause", copyingStoppedAt({ ...active, status: "PAUSED", pausedAt }, NOW)?.getTime() === pausedAt.getTime());
const lapsedAt = new Date(NOW.getTime() - 2 * DAY);
check("lapsed: stopped at access end", copyingStoppedAt({ ...active, accessUntil: lapsedAt }, NOW)?.getTime() === lapsedAt.getTime());
check("paused then lapsed: the earlier", copyingStoppedAt({ status: "PAUSED", pausedAt, accessUntil: lapsedAt }, NOW)?.getTime() === pausedAt.getTime());
check("gap starts a day before it stopped", copyGapFrom(lapsedAt, NOW).getTime() === lapsedAt.getTime() - DAY);
check("gap never reaches back more than 30 days", copyGapFrom(new Date(NOW.getTime() - 90 * DAY), NOW).getTime() === NOW.getTime() - PRIVATE_CLIENT_GAP_MAX_DAYS * DAY);

// ---- wiring (source checks) ----
const capperHelper = read("src/server/data/capper-find-or-create.ts");
const copyFn = capperHelper.slice(capperHelper.indexOf("export async function copyCappersForRecipient"));
check("capper copy writes CAPPER_INSERT_COLUMNS", copyFn.includes("CAPPER_INSERT_COLUMNS.map"));
check("capper copy values line up with CAPPER_INSERT_COLUMNS (10)", CAPPER_INSERT_COLUMNS.length === 10 && /SELECT gen_random_uuid\(\)::text, \$\{targetUserId\}, s\.name, s\."photoUrl", s\.source, s\."customSource", NULL,\s+s\."sportSpecialization", s\."colorTag", now\(\)/.test(copyFn));
check("capper copy is ON CONFLICT on the index key", copyFn.includes(`ON CONFLICT ("userId", lower(btrim(name))) DO NOTHING`));

const history = read("src/server/data/private-client-history.ts");
check("each batch takes the per-user pick-insert lock", (history.match(/pg_advisory_xact_lock\(hashtextextended\(\$\{"pick-insert:" \+ targetUserId\}, 0\)\)/g) ?? []).length === 2);

const recipients = read("src/server/data/pick-recipients.ts");
check("fan-out skips paused / lapsed private clients", recipients.includes(`privateClient: { is: { status: "ACTIVE", accessUntil: { gt: now } } }`) && recipients.includes(`privateClient: { is: null }`));

const clients = read("src/server/data/private-clients.ts");
check("add runs setup", /await setupPrivateClient\(id, now\)/.test(clients));
check("setup makes them an ACTIVE recipient", clients.includes("prisma.pickRecipient.upsert") && clients.includes(`update: { status: "ACTIVE", resumedAt: now }`));
check("setup copies from the history date", clients.includes("from: easternDayStart(row.historyFromKey)"));
check("pause records pausedAt", clients.includes(`{ status: "PAUSED", pausedAt: now }`));
check("resume and extend fill the gap", (clients.match(/await fillGapIfCopyingResumed\(before,/g) ?? []).length === 2);
check("remove deletes only that recipient row", clients.includes("tx.pickRecipient.deleteMany({ where: { sourceUserId, recipientUserId: row.userId } })"));

const payments = read("src/server/data/private-client-payments.ts");
check("a credited payment fills the gap", payments.includes("await fillGapIfCopyingResumed(b, { ...b, accessUntil: afterUntil }, now)"));

check("admin page allows time for the copy", read("src/app/(app)/admin/private-clients/page.tsx").includes("export const maxDuration = 60;"));

const migration = read("prisma/migrations/20261219010000_private_client_member_copy/migration.sql");
check("migration adds the partial unique index", migration.includes(`CREATE UNIQUE INDEX "picks_user_source_pick_key" ON "picks"("userId", "sourcePickId") WHERE "sourcePickId" IS NOT NULL;`));
check("partial index is documented", read("docs/partial-indexes.md").includes("picks_user_source_pick_key"));

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
