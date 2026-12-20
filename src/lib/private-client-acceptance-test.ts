// Private client rules (lib/private-client.ts): email normalizing, the 60-day default history start, the 14-day trial,
// +30-day extensions, access state and days left, and the admin's history-start date check. Pure, no DB.
//   npx tsx src/lib/private-client-acceptance-test.ts
import {
  clientRedirect,
  isPrivateClientEmail,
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
expect("a bounce from a client page opens Private client", [signInModeFromParams(null, "/membership"), signInModeFromParams(null, "/membership?paid=1"), signInModeFromParams(null, "/welcome"), signInModeFromParams(null, "/portal"), signInModeFromParams(null, "/portal/membership")], ["client", "client", "client", "client", "client"]);
expect("other callbacks open Member", [signInModeFromParams(null, "/dashboard"), signInModeFromParams(null, "/portalx"), signInModeFromParams(null, "/membershipx"), signInModeFromParams("member", "/picks")], ["member", "member", "member", "member"]);
expect("a listed email is a client's", isPrivateClientEmail("Client@Example.com", true), true);
expect("an unlisted email is not", isPrivateClientEmail("client@example.com", false), false);
expect("no email never is", isPrivateClientEmail(null, true), false);
expect("the source account never is, even if listed", isPrivateClientEmail(` ${PRIVATE_CLIENT_SOURCE_EMAIL.toUpperCase()} `, true), false);
{
  const t = new Date("2026-12-19T12:00:00.000Z").getTime();
  const now = new Date(t);
  expect("active and set up: no redirect", clientRedirect({ status: "ACTIVE", accessUntilMs: t + 86400000, setUp: true }, now), null);
  expect("active, not set up: setup stop", clientRedirect({ status: "ACTIVE", accessUntilMs: t + 86400000, setUp: false }, now), "/welcome");
  expect("lapsed: membership page", clientRedirect({ status: "ACTIVE", accessUntilMs: t - 1, setUp: true }, now), "/membership");
  expect("paused: membership page", clientRedirect({ status: "PAUSED", accessUntilMs: t + 86400000, setUp: true }, now), "/membership");
  expect("lapsed beats not set up", clientRedirect({ status: "ACTIVE", accessUntilMs: t - 1, setUp: false }, now), "/membership");
}

expect("email is trimmed and lower-cased", normalizeClientEmail("  Client@Example.COM "), "client@example.com");
expect("plausible emails", [isPlausibleEmail("a@b.co"), isPlausibleEmail("a@b"), isPlausibleEmail("a b@c.co"), isPlausibleEmail("")], [true, false, false, false]);

expect("default history start is 30 Eastern days back", defaultHistoryFromKey(NOW), "2026-11-18");
// 03:00 UTC Dec 18 is still Dec 17 in Eastern time.
expect("default history start uses the Eastern day", defaultHistoryFromKey(new Date("2026-12-18T03:00:00.000Z")), "2026-11-17");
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
