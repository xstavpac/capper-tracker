// Private client rules (lib/private-client.ts): email normalizing, the 60-day default history start, the 14-day trial,
// +30-day extensions, access state and days left, and the admin's history-start date check. Pure, no DB.
//   npx tsx src/lib/private-client-acceptance-test.ts
import {
  belongsInPortal,
  clientAccess,
  PRIVATE_CLIENT_SOURCE_EMAIL,
  signInModeFromParams,
  dateKeyToDbDate,
  daysLeft,
  dbDateToDateKey,
  defaultHistoryFromKey,
  extendedAccessUntil,
  isPlausibleEmail,
  normalizeClientEmail,
  parseHistoryFromKey,
  trialAccessUntil,
} from "@/lib/private-client";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const DAY = 86400000;
// 2026-12-18 08:00 UTC = 03:00 Eastern on Dec 18.
const NOW = new Date("2026-12-18T08:00:00.000Z");

// Sign-in sides and portal routing.
expect("sign-in opens Member by default", signInModeFromParams(null, null), "member");
expect("?as=client opens Private client", signInModeFromParams("client", null), "client");
expect("a bounce from /portal opens Private client", [signInModeFromParams(null, "/portal"), signInModeFromParams(null, "/portal/x")], ["client", "client"]);
expect("other callbacks open Member", [signInModeFromParams(null, "/dashboard"), signInModeFromParams(null, "/portalx"), signInModeFromParams("member", "/picks")], ["member", "member", "member"]);
expect("a listed email belongs in the portal", belongsInPortal("Client@Example.com", true), true);
expect("an unlisted email does not", belongsInPortal("client@example.com", false), false);
expect("no email never does", belongsInPortal(null, true), false);
expect("the source account never does, even if listed", belongsInPortal(` ${PRIVATE_CLIENT_SOURCE_EMAIL.toUpperCase()} `, true), false);

expect("email is trimmed and lower-cased", normalizeClientEmail("  Client@Example.COM "), "client@example.com");
expect("plausible emails", [isPlausibleEmail("a@b.co"), isPlausibleEmail("a@b"), isPlausibleEmail("a b@c.co"), isPlausibleEmail("")], [true, false, false, false]);

expect("default history start is 60 Eastern days back", defaultHistoryFromKey(NOW), "2026-10-19");
// 03:00 UTC Dec 18 is still Dec 17 in Eastern time.
expect("default history start uses the Eastern day", defaultHistoryFromKey(new Date("2026-12-18T03:00:00.000Z")), "2026-10-18");
expect("date key round-trips through the DB date", dbDateToDateKey(dateKeyToDbDate("2026-10-19")), "2026-10-19");

expect("trial is 14 days", trialAccessUntil(NOW).toISOString(), new Date(NOW.getTime() + 14 * DAY).toISOString());

const future = new Date(NOW.getTime() + 3 * DAY);
const past = new Date(NOW.getTime() - 5 * DAY);
expect("extend adds 30 days on top of time left", extendedAccessUntil(future, NOW).toISOString(), new Date(future.getTime() + 30 * DAY).toISOString());
expect("extend after lapse counts from now", extendedAccessUntil(past, NOW).toISOString(), new Date(NOW.getTime() + 30 * DAY).toISOString());

expect("access states", [
  clientAccess({ status: "ACTIVE", accessUntil: future }, NOW),
  clientAccess({ status: "ACTIVE", accessUntil: past }, NOW),
  clientAccess({ status: "PAUSED", accessUntil: future }, NOW),
  clientAccess({ status: "ACTIVE", accessUntil: NOW }, NOW),
], ["active", "expired", "paused", "expired"]);

expect("days left rounds up, 0 once passed", [daysLeft(future, NOW), daysLeft(new Date(NOW.getTime() + 2 * 3600000), NOW), daysLeft(past, NOW)], [3, 1, 0]);

expect("history date check", [
  parseHistoryFromKey("2026-10-01", NOW),
  parseHistoryFromKey(" 2026-12-18 ", NOW),
  parseHistoryFromKey("2026-12-19", NOW),
  parseHistoryFromKey("2026-02-30", NOW),
  parseHistoryFromKey("10/01/2026", NOW),
], ["2026-10-01", "2026-12-18", null, null, null]);

console.log(failures > 0 ? `\n${failures} check(s) FAILED.` : "\nAll checks passed.");
process.exit(failures > 0 ? 1 : 0);
