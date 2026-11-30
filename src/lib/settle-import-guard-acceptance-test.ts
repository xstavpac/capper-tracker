// lib/settle.ts must stay importable from client components: no prisma, no
// server modules, no odds.ts, no lib/parse-catalog.ts (heavy) - in fact no
// imports at all. Two checks:
//   1. its source has no import / require / export-from statement;
//   2. esbuild bundles it for the browser with nothing marked external and
//      every module path it pulled in is settle.ts itself - so nothing a
//      bundler could follow from it reaches prisma or the parser.
// It already ships in client bundles through lib/pick-display.ts (winUnits),
// which "use client" components such as components/picks/pick-ledger.tsx import.
// Run with: npx tsx src/lib/settle-import-guard-acceptance-test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const file = join(__dirname, "settle.ts");
const source = readFileSync(file, "utf8");
// Strip comments so prose that mentions "import" can't trip (or hide) anything.
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

expect("no import statements", code.match(/^\s*import\b.*$/gm) ?? [], []);
expect("no dynamic import()", code.match(/\bimport\s*\(/g) ?? [], []);
expect("no require()", code.match(/\brequire\s*\(/g) ?? [], []);
expect("no export ... from", code.match(/^\s*export\s+[^;]*\bfrom\s+["']/gm) ?? [], []);

const result = buildSync({
  entryPoints: [file],
  bundle: true,
  platform: "browser",
  format: "esm",
  write: false,
  metafile: true,
  logLevel: "silent",
});
const inputs = Object.keys(result.metafile.inputs).map((p) => p.replace(/\\/g, "/"));
expect("browser bundle pulls in settle.ts only", inputs.map((p) => p.split("/").pop()), ["settle.ts"]);
const out = result.outputFiles[0].text;
for (const banned of ["prisma", "parse-catalog", "server/data", "@prisma/client", "server-only"]) {
  expect(`browser bundle has no "${banned}"`, out.includes(banned), false);
}
console.log(`(browser bundle: ${out.length} bytes)`);

if (failures > 0) {
  console.log(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("\nlib/settle.ts is client-safe.");
