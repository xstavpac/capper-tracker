// The automation banner's status pill: never claims picks are arriving before a token has been used.
//   npx tsx src/lib/bot-banner-status-acceptance-test.ts
import { botBannerCta, botBannerLabel, botBannerState } from "./bot-banner-status";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label} -> actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  if (!pass) failures++;
}
const now = Date.parse("2026-12-29T18:00:00Z");
const ago = (min: number) => new Date(now - min * 60000);

check("no tokens: ready to connect", botBannerState([], now).state, "none");
check("unused token: waiting", botBannerState([{ lastUsedAt: null }], now).state, "token");
check("used 4 minutes ago: receiving", botBannerState([{ lastUsedAt: null }, { lastUsedAt: ago(4) }], now).state, "receiving");
check("used 3 days ago: quiet", botBannerState([{ lastUsedAt: ago(3 * 24 * 60) }], now).state, "quiet");
check("newest use wins", botBannerState([{ lastUsedAt: ago(3 * 24 * 60) }, { lastUsedAt: ago(10) }], now).lastUsedAt?.toISOString(), ago(10).toISOString());
check("labels", [botBannerLabel("none", null, now), botBannerLabel("token", null, now), botBannerLabel("receiving", ago(4), now), botBannerLabel("quiet", ago(3 * 24 * 60), now)], [
  "Ready to connect",
  "Waiting for first pick",
  "Receiving · 4 min ago",
  "Last pick 3 days ago",
]);
check("buttons", ["none", "token", "receiving", "quiet"].map((s) => botBannerCta(s as never)), ["Set up my bot", "Finish setup", "Manage my bot", "Manage my bot"]);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
