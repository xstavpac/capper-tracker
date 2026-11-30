// Temporary (reverted before merge): logs every outside request a test process makes. Log only.
const path = require("node:path");
const test = path.relative(process.cwd(), process.argv[1] || "").split(path.sep).join("/");
const seen = new Set();
function note(raw) {
  try {
    const u = new URL(raw);
    if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname)) return;
    const key = u.hostname + u.pathname;
    if (!seen.has(key)) {
      seen.add(key);
      process.stdout.write(`LIVE-NET | ${test} | ${key}\n`);
    }
  } catch {}
}
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  note(input instanceof Request ? input.url : String(input));
  return realFetch(input, init);
};
for (const mod of ["node:http", "node:https"]) {
  const m = require(mod);
  for (const fn of ["request", "get"]) {
    const real = m[fn];
    m[fn] = function (a, ...rest) {
      const scheme = mod === "node:https" ? "https" : "http";
      note(typeof a === "string" || a instanceof URL ? String(a) : `${scheme}://${a.hostname || a.host || "localhost"}${a.path || "/"}`);
      return real.call(this, a, ...rest);
    };
  }
}
