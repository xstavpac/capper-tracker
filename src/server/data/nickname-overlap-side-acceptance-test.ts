// leadNickname (bulk-import-core.ts) with two teams whose names share letters but not words: "nets" sits inside
// "hornets" as letters only. The old guard ("a shorter name found only inside the other's does not count") compared
// letters, so "Nets vs Hornets ML" dropped the Nets, read the Hornets alone and saved a Hornets side for a line that
// names both teams. Inside now means whole words: "arizona" inside "arizona state" still doesn't count on its own.
//
// No database and no network: the odds board is an injected loader, global fetch answers every feed with an empty list
// and refuses the Odds API. Listed in PURE_DESPITE_PRISMA_IMPORT. Run with:
//   npx tsx src/server/data/nickname-overlap-side-acceptance-test.ts
//
//   PART A - Nets / Hornets.
//   PART B - names nested as whole words still work (college schools).
//   PART C - audit: every pro pair in one league where one nickname sits inside the other's letters.
//   PART D - the real parser + resolveGameAndOdds.
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";
import { parseCatalog } from "@/lib/parse-catalog";
import { PRO_TEAMS } from "@/lib/__fixtures__/pro-teams";

const client = prisma as unknown as Record<string, unknown>;
client.$queryRaw = async () => [];

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "development";
env.ODDS_API_KEY = "test-key-never-sent-anywhere";

let failures = 0;
function expect(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${pass ? "" : `  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`);
  if (!pass) failures++;
}

const nowMs = Date.parse("2026-12-22T20:15:00Z");
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(nowMs);
    else super(...(args as [string]));
  }
  static now() {
    return nowMs;
  }
}
(globalThis as { Date: unknown }).Date = FakeDate;

globalThis.fetch = (async (input: unknown) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("the-odds-api.com")) throw new Error("unexpected Odds API call: " + url.replace(/apiKey=[^&]+/, "apiKey=***"));
  return new Response(JSON.stringify({ events: [], dates: [] }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

async function main() {
  const { resolveGameAndOdds, leadNickname } = await import("@/server/data/bulk-import-core");
  const NH = ["nets", "hornets"];

  console.log("########## PART A: Nets / Hornets ##########");
  expect("Nets vs Hornets ML -> null (names both)", leadNickname("Nets vs Hornets ML", NH), null);
  expect("Hornets vs Nets ML -> null (names both)", leadNickname("Hornets vs Nets ML", NH), null);
  expect("Nets Hornets -3.5 -> null (names both)", leadNickname("Nets Hornets -3.5", NH), null);
  expect("Nets ML -> nets", leadNickname("Nets ML", NH), "nets");
  expect("Hornets ML -> hornets", leadNickname("Hornets ML", NH), "hornets");
  expect("Brooklyn Nets +4 -> nets", leadNickname("Brooklyn Nets +4", NH), "nets");
  expect("Nets @ Hornets Nets +3 -> nets", leadNickname("Nets @ Hornets Nets +3", NH), "nets");
  expect("Nets @ Hornets Hornets -3 -> hornets", leadNickname("Nets @ Hornets Hornets -3", NH), "hornets");

  console.log("\n########## PART B: whole-word nesting still counts as inside ##########");
  const AZ = ["arizona state", "arizona"];
  expect("Arizona State ML -> arizona state", leadNickname("Arizona State ML", AZ), "arizona state");
  expect("Arizona ML -> arizona", leadNickname("Arizona ML", AZ), "arizona");
  expect("Arizona State @ Arizona Arizona +3 -> arizona", leadNickname("Arizona State @ Arizona Arizona +3", AZ), "arizona");
  expect("Arizona State vs Arizona ML -> null (names both)", leadNickname("Arizona State vs Arizona ML", AZ), null);
  expect("Arizona State Arizona State -3 -> arizona state", leadNickname("Arizona State Arizona State -3", AZ), "arizona state");

  console.log("\n########## PART C: audit - letter overlaps, same league ##########");
  {
    const byLeague = new Map<string, string[]>();
    for (const [league, , , nick] of PRO_TEAMS) byLeague.set(league, [...(byLeague.get(league) ?? []), nick]);
    let pairs = 0;
    for (const [league, nicks] of byLeague) {
      for (const a of nicks) {
        for (const b of nicks) {
          const la = a.toLowerCase();
          const lb = b.toLowerCase();
          if (a === b || !lb.includes(la) || (" " + lb + " ").includes(" " + la + " ")) continue;
          pairs++;
          const pair = [la, lb];
          expect(`${league} ${a} ML -> ${la}`, leadNickname(`${a} ML`, pair), la);
          expect(`${league} ${b} ML -> ${lb}`, leadNickname(`${b} ML`, pair), lb);
          expect(`${league} ${a} vs ${b} ML -> null`, leadNickname(`${a} vs ${b} ML`, pair), null);
          expect(`${league} ${b} @ ${a} ${a} +3 -> ${la}`, leadNickname(`${b} @ ${a} ${a} +3`, pair), la);
        }
      }
    }
    expect("the audit found the letter-overlap pairs (Nets/Hornets at least)", pairs >= 1, true);
  }

  console.log("\n########## PART D: the real import path ##########");
  {
    const NETS = "Brooklyn Nets";
    const HORNETS = "Charlotte Hornets";
    const board: OddsGame[] = [
      {
        id: "g1",
        sportKey: "basketball_nba",
        homeTeam: HORNETS,
        awayTeam: NETS,
        commenceTime: "2026-12-23T00:00:00Z",
        bookmakers: [
          {
            key: "draftkings",
            title: "DraftKings",
            markets: [
              { key: "h2h", outcomes: [{ name: HORNETS, price: -150 }, { name: NETS, price: 130 }] },
              { key: "spreads", outcomes: [{ name: HORNETS, price: -110, point: -3 }, { name: NETS, price: -110, point: 3 }] },
            ],
          },
        ],
      },
    ];
    const getOdds = async (sportKey: string) => board.filter((g) => g.sportKey === sportKey);
    const resolve = async (text: string) => {
      const [p] = parseCatalog(text, []).picks;
      if (!p) return null;
      const r = await resolveGameAndOdds({ ...p, raw: p.raw ?? text }, getOdds, { retryOnMiss: false });
      return { game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, side: r.pickedSide };
    };
    expect("NBA Nets vs Hornets ML -> no side (used to save the Hornets)", await resolve("Capper\nNBA Nets vs Hornets ML 1u"), { game: "Brooklyn Nets @ Charlotte Hornets", side: null });
    expect("NBA Nets @ Hornets Nets +3 -> Nets (away)", await resolve("Capper\nNBA Nets @ Hornets Nets +3 1u"), { game: "Brooklyn Nets @ Charlotte Hornets", side: "AWAY" });
    expect("NBA Nets ML (vs Hornets) -> Nets (away)", (await resolve("Capper\nNBA Nets ML (vs Hornets) 1u"))?.side, "AWAY");
    expect("NBA Hornets ML (vs Nets) -> Hornets (home)", (await resolve("Capper\nNBA Hornets ML (vs Nets) 1u"))?.side, "HOME");
  }
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    if (failures > 0) {
      console.log(`\n${failures} FAILED`);
      process.exit(1);
    }
    console.log("\nall passed");
    process.exit(0);
  });
