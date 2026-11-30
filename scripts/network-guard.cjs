// Preloaded into every test process by scripts/run-tests.mjs (through
// NODE_OPTIONS, so processes a test starts get it too): a test may only talk to
// this machine (the local Postgres, a server it starts itself). A request to
// anywhere else is refused with a message naming it, and the process exits 1 even
// when the code under test caught the error or the test then passed.
//
// Why: tests that read a live feed pass or fail with that day's games. Answer the
// request from a saved fixture or a stubbed fetch instead
// (src/server/data/__fixtures__/mock-fetch.ts).
//
// Two layers: fetch (so the message can name the URL) and net.Socket's connect
// (http, https, tls and anything else built on a Node socket). Query strings are
// never printed - they can carry API keys.
//
// To run one test by hand under the guard:
//   node --require ./scripts/network-guard.cjs --require ./scripts/server-only-stub.cjs --import tsx <file>
const net = require("node:net");

const isLocal = (host) => /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\])$/i.test(host);

const blocked = [];
function refuse(target) {
  blocked.push(target);
  const message =
    `[network-guard] outside network request blocked: ${target}\n` +
    "Tests must not reach the network. Answer this request from a saved fixture or a stubbed fetch (src/server/data/__fixtures__/mock-fetch.ts).";
  process.stderr.write(message + "\n");
  return new Error(message);
}

process.on("exit", () => {
  if (blocked.length === 0) return;
  process.stderr.write(`FAIL: [network-guard] this test made ${blocked.length} outside network request(s): ${[...new Set(blocked)].join(", ")}\n`);
  process.exitCode = 1;
});

const realFetch = globalThis.fetch;
globalThis.fetch = function guardedFetch(input, init) {
  let url = null;
  try {
    url = new URL(input instanceof Request ? input.url : input);
  } catch {
    // Not a URL: let fetch raise its own error.
  }
  if (url && (url.protocol === "http:" || url.protocol === "https:") && !isLocal(url.hostname)) {
    return Promise.reject(refuse(url.origin + url.pathname));
  }
  return realFetch(input, init);
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  // net.connect passes its arguments already normalized, as one [options, callback] array.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  let host;
  let port;
  let path; // a pipe or unix socket: always this machine
  if (first && typeof first === "object") ({ host, port, path } = first);
  else if (typeof first === "string" && Number.isNaN(Number(first))) path = first;
  else {
    port = first;
    if (typeof args[1] === "string") host = args[1];
  }
  if (!path && host && !isLocal(host)) {
    const error = refuse(`${host}:${port}`);
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return realConnect.apply(this, args);
};
