// Regex backslashes in raw SQL. Prisma.sql (and $queryRaw / $executeRaw as tags) build the
// statement from the template's COOKED strings, so a single backslash in the source is an
// escape that JavaScript drops: `\w` reaches Postgres as `w`, `\s` as `s`, `\M` as `M`, and
// `\b` becomes a backspace. The DB Monitor shipped with that bug: its write check never
// matched and no measured column width was ever applied (2026-12-01).
//
// 1. The text actually sent, for every query that carries a regex: the DB Monitor read,
//    the daily snapshot's current-statements read (DB Health's is in db-health-acceptance-test).
// 2. The patterns as sent still do their job (JS regex has the same \w \s \. meaning).
// 3. A guard over every SQL template in src/: no single backslash except \n \t \r \` \$.
// Pure, no DB. Run with:
//   npx tsx src/lib/sql-regex-backslash-acceptance-test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { CANDIDATE_POOL, EXEC_POOL, dbMonitorSql } from "@/server/data/db-monitor";
import { READ_CURRENT_SQL } from "@/server/data/query-stat-snapshots";
import { DEFAULT_ROW_BYTES } from "@/lib/db-monitor";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const PATTERN_HEAD = `'(^|[^.\\w"]|"?public"?\\.)"?('`;
const PATTERN_TAIL = `')"?($|[^\\w"])'`;

// ---- 1. the text actually sent ----
{
  const sql = dbMonitorSql('{"picks.id":25}', "bytes");
  const sent = sql.text;
  expect("monitor: public-table pattern keeps \\w and \\.", [sent.includes(PATTERN_HEAD), sent.includes(PATTERN_TAIL)], [true, true]);
  expect("monitor: write check keeps \\s and \\M", sent.includes(`s.query ~* '^\\s*(INSERT|UPDATE|DELETE)\\M' THEN 0`), true);
  expect("monitor: select-list cut keeps \\s", sent.includes(`substring(s.query from '^(.*?)\\sFROM\\s')`), true);
  expect("monitor: column matcher keeps \\w and \\.", sent.includes(`'"(\\w+)"\\."(\\w+)"', 'g'`), true);
  expect("monitor: no regex lost its backslash", /'\^s\*\(|\[\^\.w"\]|\(w\+\)|sFROMs|DELETE\)M'/.test(sent), false);
  expect("monitor: params are widths, default bytes, sort, pool, exec-time pool", sql.values, ['{"picks.id":25}', DEFAULT_ROW_BYTES, "bytes", CANDIDATE_POOL, EXEC_POOL]);
  expect("monitor: IN-list grouping keeps \\( \\$ \\d", sent.includes(`regexp_replace(regexp_replace(query, 'IN \\((\\$\\d+(, ?)?)+\\)', 'IN ($...)', 'g'), '\\$\\d+', '$n', 'g') AS shape`), true);

  const snap = READ_CURRENT_SQL.text;
  expect("snapshot: public-table pattern keeps \\w and \\.", [snap.includes(PATTERN_HEAD), snap.includes(PATTERN_TAIL)], [true, true]);
}

// ---- 2. the patterns as sent still work ----
{
  const sent = dbMonitorSql("{}", "bytes").text;
  const lit = (re: RegExp) => (re.exec(sent)?.[1] ?? "").replace(/''/g, "'");
  const head = lit(/SELECT '((?:[^']|'')*)' \|\| string_agg/);
  const tail = lit(/\|\| '((?:[^']|'')*)' AS pattern/);
  const table = new RegExp(`${head}picks|users${tail}`);
  expect("pattern: quoted public table", table.test(`SELECT "public"."picks"."id" FROM "public"."picks"`), true);
  expect("pattern: bare table", table.test("SELECT id FROM picks p"), true);
  expect("pattern: another schema's table is not public", table.test(`SELECT id FROM auth.users`), false);
  expect("pattern: a longer word is not the table", table.test(`SELECT id FROM nfl_picks_x`), false);

  const write = new RegExp(lit(/s\.query ~\* '((?:[^']|'')*)' THEN 0/).replace(/\\M$/, "\\b"), "i");
  expect("write check: INSERT / UPDATE / DELETE with leading space", ["INSERT INTO x", "  update picks SET", "\nDELETE FROM x"].map((q) => write.test(q)), [true, true, true]);
  expect("write check: SELECT and INSERTED-like words are not writes", ["SELECT 1", "INSERTED"].map((q) => write.test(q)), [false, false]);

  const cut = new RegExp(lit(/substring\(s\.query from '((?:[^']|'')*)'\)/).replace("(.*?)", "([\\s\\S]*?)"));
  const cols = new RegExp(lit(/, '((?:[^']|'')*)', 'g'\) AS m\(a\)/), "g");
  const q = `SELECT "public"."picks"."id", "public"."picks"."userId" FROM "public"."picks" WHERE "public"."picks"."status" = $1`;
  const list = (cut.exec(q)?.[1] ?? "").replaceAll('"public".', "");
  expect("column matcher: the select list's table.column names only", Array.from(list.matchAll(cols), (m) => `${m[1]}.${m[2]}`), ["picks.id", "picks.userId"]);
}

// ---- 3. guard: every SQL template in src/ ----
{
  const root = join(__dirname, "..", "..");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  walk(join(root, "src"));

  // A raw template's backslash escapes that cook into what was written.
  const SAFE = new Set(["\\", "n", "t", "r", "`", "$", "\n", "\r"]);
  const lone = (raw: string) => {
    const bad: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== "\\") continue;
      if (!SAFE.has(raw[i + 1])) bad.push(raw.slice(i, i + 2));
      i++;
    }
    return bad;
  };
  const isSqlTag = (t: string) => /(^|\.)(sql|\$queryRaw|\$executeRaw)(<.*>)?$/s.test(t);
  const isRawCall = (t: string) => /(^|\.)(raw|\$queryRawUnsafe|\$executeRawUnsafe)$/.test(t);

  let templates = 0;
  const found: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    if (!/Prisma\.sql|\$queryRaw|\$executeRaw|Prisma\.raw/.test(text)) continue;
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
    const check = (node: ts.TemplateLiteral | ts.StringLiteral) => {
      templates++;
      const raw = node.getText(sf).slice(1, -1);
      const bad = lone(raw);
      if (bad.length) found.push(`${relative(root, f).replace(/\\/g, "/")}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${bad.join(" ")}`);
    };
    const visit = (n: ts.Node) => {
      if (ts.isTaggedTemplateExpression(n) && isSqlTag(n.tag.getText(sf))) check(n.template);
      if (ts.isCallExpression(n) && isRawCall(n.expression.getText(sf))) {
        for (const a of n.arguments) if (ts.isTemplateLiteral(a) || ts.isStringLiteral(a)) check(a);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  expect("guard: scanned the SQL templates (sanity)", templates > 50, true);
  expect("guard: no SQL template has a single-backslash regex escape", found, []);
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
