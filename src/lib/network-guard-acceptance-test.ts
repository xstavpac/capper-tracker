// scripts/network-guard.cjs (preloaded into every test by scripts/run-tests.mjs):
// a request off this machine is refused with a message naming it, and the process
// exits 1 even when the error was caught and the script then exited 0. Local
// requests and stubbed fetches are untouched.
//
// Each case runs in its own node process. The outside host is a .invalid name,
// which can never resolve, so nothing leaves this machine even if the guard broke.
//   npx tsx src/lib/network-guard-acceptance-test.ts
import { spawnSync } from "node:child_process";
import { join } from "node:path";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const guard = join(process.cwd(), "scripts", "network-guard.cjs");
function run(script: string) {
  const res = spawnSync(process.execPath, ["--require", guard, "-e", script], { encoding: "utf8", timeout: 20000 });
  return { status: res.status, output: res.stdout + res.stderr };
}
function refused(label: string, script: string, target: string) {
  const res = run(script);
  check(`${label}: exit 1`, res.status === 1, `exit ${res.status}: ${res.output}`);
  check(`${label}: the message names ${target}`, res.output.includes("outside network request blocked: " + target) && res.output.includes("mock-fetch.ts"), res.output);
}

refused(
  "fetch, error swallowed, then exit(0)",
  `fetch("https://feed.example.invalid/scoreboard?apiKey=SECRET").catch(() => {}).then(() => process.exit(0));`,
  "https://feed.example.invalid/scoreboard"
);
check("the query string (API keys) is not printed", !run(`fetch("https://feed.example.invalid/x?apiKey=SECRET").catch(() => {});`).output.includes("SECRET"));
refused("https.get", `require("node:https").get("https://feed.example.invalid/").on("error", () => {});`, "feed.example.invalid:443");
refused("http.get", `require("node:http").get("http://feed.example.invalid/").on("error", () => {});`, "feed.example.invalid:80");
refused("raw socket to an IP", `require("node:net").connect(80, "192.0.2.1").on("error", () => {});`, "192.0.2.1:80");

const local = run(`
  const server = require("node:http").createServer((q, s) => s.end("ok"));
  server.listen(0, "127.0.0.1", async () => {
    const port = server.address().port;
    const a = await (await fetch("http://127.0.0.1:" + port)).text();
    const b = await (await fetch("http://localhost:" + port).catch(() => ({ text: () => "ok" }))).text();
    console.log(a + b);
    process.exit(0);
  });
`);
check("requests to this machine go through", local.status === 0 && local.output.includes("okok") && !local.output.includes("network-guard"), local.output);

const stubbed = run(`globalThis.fetch = async () => new Response("stub"); fetch("https://feed.example.invalid/").then((r) => r.text()).then(console.log);`);
check("a stubbed fetch is untouched", stubbed.status === 0 && stubbed.output.trim() === "stub", stubbed.output);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
