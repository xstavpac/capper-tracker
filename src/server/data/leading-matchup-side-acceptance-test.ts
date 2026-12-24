// A line that opens with the game's matchup and then names the team bet on - "<Team> @ <Team> <Team> <line>" - reads
// that last team as the side, at import (leadNickname -> pickedSide) and in grading (textPickedSide, for a pick saved
// with no side). 2026-12-23 Daily Ref: "Pistons @ Thunder Thunder -1.5" was saved with no side and sat in Pending as
// "the bet text names both teams" though the Thunder were plainly the pick (Pistons won outright: a LOSS).
//
// No database and no network: the odds board is an injected loader, global fetch answers every feed with an empty list
// and refuses the Odds API. Listed in PURE_DESPITE_PRISMA_IMPORT. Run with:
//   npx tsx src/server/data/leading-matchup-side-acceptance-test.ts
//
//   PART A - the shape helper on its own.
//   PART B - grading with no stored side: spread, moneyline, team total, both orders, full names, college schools.
//   PART C - what stays ambiguous (manual grading), and lines that already graded.
//   PART D - import: leadNickname and the real parser + resolveGameAndOdds record the side.
import { prisma } from "@/lib/prisma";
import type { OddsGame } from "@/server/data/odds";
import { parseCatalog } from "@/lib/parse-catalog";
import { teamAfterLeadingMatchup } from "@/lib/leading-matchup";
import { gradePick, textPickedSide, isTextSideAmbiguous } from "@/server/data/grading";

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

const THUNDER = "Oklahoma City Thunder";
const PISTONS = "Detroit Pistons";
// The real final: Pistons won outright at OKC.
const PISTONS_WIN = { home: 108, away: 112 };
const THUNDER_WIN = { home: 115, away: 104 };

async function main() {
  console.log("########## PART A: the shape helper ##########");
  {
    const words = (map: Record<string, string>) => (phrase: string) =>
      [...new Set(phrase.split(/\s+/).flatMap((w) => (map[w] ? [map[w]] : [])))];
    const nba = words({ pistons: "DET", thunder: "OKC" });
    expect("Pistons @ Thunder Thunder -1.5 -> OKC", teamAfterLeadingMatchup("Pistons @ Thunder Thunder -1.5", nba), "OKC");
    expect("Pistons@Thunder Pistons +1.5 (no spaces round @) -> DET", teamAfterLeadingMatchup("Pistons@Thunder Pistons +1.5", nba), "DET");
    expect("Pistons vs Thunder Thunder ML -> OKC", teamAfterLeadingMatchup("Pistons vs Thunder Thunder ML", nba), "OKC");
    expect("Pistons vs. Thunder Thunder ML -> OKC", teamAfterLeadingMatchup("Pistons vs. Thunder Thunder ML", nba), "OKC");
    expect("Pistons at Thunder Thunder ML -> OKC", teamAfterLeadingMatchup("Pistons at Thunder Thunder ML", nba), "OKC");
    expect("Pistons v Thunder Pistons ML -> DET", teamAfterLeadingMatchup("Pistons v Thunder Pistons ML", nba), "DET");
    expect("Pistons @ Thunder -1.5 (nothing after the matchup) -> null", teamAfterLeadingMatchup("Pistons @ Thunder -1.5", nba), null);
    expect("Pistons @ Thunder Pistons Thunder -1.5 (both after) -> null", teamAfterLeadingMatchup("Pistons @ Thunder Pistons Thunder -1.5", nba), null);
    expect("Thunder -1.5 vs Pistons (no leading matchup) -> null", teamAfterLeadingMatchup("Thunder -1.5 vs Pistons", nba), null);
    expect("no separator -> null", teamAfterLeadingMatchup("Pistons Thunder Thunder -1.5", nba), null);
  }

  console.log("\n########## PART B: grading with no stored side ##########");
  {
    const spread = (detail: string, line: number, s: { home: number; away: number }, home = THUNDER, away = PISTONS) =>
      gradePick("SPREAD", detail, line, home, away, s.home, s.away, null);
    expect("the reported pick: Pistons @ Thunder Thunder -1.5, Pistons win -> LOSS", spread("Pistons @ Thunder Thunder -1.5", -1.5, PISTONS_WIN), "LOSS");
    expect("same, Thunder win by 11 -> WIN", spread("Pistons @ Thunder Thunder -1.5", -1.5, THUNDER_WIN), "WIN");
    expect("Pistons @ Thunder Pistons +1.5, Pistons win -> WIN", spread("Pistons @ Thunder Pistons +1.5", 1.5, PISTONS_WIN), "WIN");
    expect(
      "full names: Detroit Pistons @ Oklahoma City Thunder Thunder -1.5 -> LOSS",
      spread("Detroit Pistons @ Oklahoma City Thunder Thunder -1.5", -1.5, PISTONS_WIN),
      "LOSS"
    );
    expect("textPickedSide reads the Thunder (home) only", textPickedSide("Pistons @ Thunder Thunder -1.5", THUNDER, PISTONS), { home: true, away: false, ambiguous: false });
    expect("isTextSideAmbiguous: no longer flagged", isTextSideAmbiguous("SPREAD", "Pistons @ Thunder Thunder -1.5", THUNDER, PISTONS, null), false);

    const ml = (detail: string, s: { home: number; away: number }) => gradePick("MONEYLINE", detail, null, THUNDER, PISTONS, s.home, s.away, null);
    expect("moneyline: Pistons @ Thunder Thunder ML, Pistons win -> LOSS", ml("Pistons @ Thunder Thunder ML", PISTONS_WIN), "LOSS");
    expect("moneyline: Pistons vs Thunder Pistons ML, Pistons win -> WIN", ml("Pistons vs Thunder Pistons ML", PISTONS_WIN), "WIN");

    const tt = (detail: string, line: number) => gradePick("TEAM_TOTAL", detail, line, THUNDER, PISTONS, PISTONS_WIN.home, PISTONS_WIN.away, null);
    expect("team total: Pistons @ Thunder Thunder over 110.5 (OKC scored 108) -> LOSS", tt("Pistons @ Thunder Thunder over 110.5", 110.5), "LOSS");
    expect("team total: Pistons @ Thunder Pistons over 110.5 (DET scored 112) -> WIN", tt("Pistons @ Thunder Pistons over 110.5", 110.5), "WIN");

    // College: a school name inside the other's ("arizona" in "arizona state") still reads the right side.
    expect(
      "NCAAF: Arizona @ Arizona State Arizona State -3, home wins by 7 -> WIN",
      gradePick("SPREAD", "Arizona @ Arizona State Arizona State -3", -3, "Arizona State Sun Devils", "Arizona Wildcats", 27, 20, null),
      "WIN"
    );
    expect(
      "NCAAF: Arizona State @ Arizona Arizona +3, home loses by 7 -> LOSS",
      gradePick("SPREAD", "Arizona State @ Arizona Arizona +3", 3, "Arizona Wildcats", "Arizona State Sun Devils", 20, 27, null),
      "LOSS"
    );
  }

  console.log("\n########## PART C: still ambiguous, and what already graded ##########");
  {
    const spread = (detail: string) => gradePick("SPREAD", detail, -1.5, THUNDER, PISTONS, PISTONS_WIN.home, PISTONS_WIN.away, null);
    expect("Pistons @ Thunder -1.5 (no team after the matchup) -> pending", spread("Pistons @ Thunder -1.5"), null);
    expect("Pistons @ Thunder Pistons Thunder -1.5 -> pending", spread("Pistons @ Thunder Pistons Thunder -1.5"), null);
    expect("Pistons/Thunder -1.5 -> pending", spread("Pistons/Thunder -1.5"), null);
    expect("isTextSideAmbiguous: Pistons @ Thunder -1.5 still flagged", isTextSideAmbiguous("SPREAD", "Pistons @ Thunder -1.5", THUNDER, PISTONS, null), true);
    // The same capper's total on the same card graded fine before and still does.
    expect(
      "total: Pistons @ Thunder Under 218.5 (220 scored) -> LOSS",
      gradePick("TOTAL", "Pistons @ Thunder Under 218.5", 218.5, THUNDER, PISTONS, PISTONS_WIN.home, PISTONS_WIN.away, null),
      "LOSS"
    );
    expect("Thunder -1.5 (one team) unchanged -> LOSS", spread("Thunder -1.5"), "LOSS");
    // A stored side always wins over the text.
    expect(
      "stored AWAY beats the text -> WIN",
      gradePick("SPREAD", "Pistons @ Thunder Thunder -1.5", 1.5, THUNDER, PISTONS, PISTONS_WIN.home, PISTONS_WIN.away, "AWAY"),
      "WIN"
    );
  }

  console.log("\n########## PART D: import records the side ##########");
  {
    const { resolveGameAndOdds, leadNickname } = await import("@/server/data/bulk-import-core");
    expect("leadNickname: Pistons @ Thunder Thunder -1.5 -> thunder", leadNickname("Pistons @ Thunder Thunder -1.5", ["pistons", "thunder"]), "thunder");
    expect("leadNickname: Pistons @ Thunder Pistons ML -> pistons", leadNickname("Pistons @ Thunder Pistons ML", ["pistons", "thunder"]), "pistons");
    expect("leadNickname: Pistons @ Thunder -1.5 -> null", leadNickname("Pistons @ Thunder -1.5", ["pistons", "thunder"]), null);
    expect("leadNickname: Pistons vs Thunder ML -> null", leadNickname("Pistons vs Thunder ML", ["pistons", "thunder"]), null);
    expect(
      "leadNickname: Arizona State @ Arizona Arizona +3 -> arizona (the shorter school after the matchup)",
      leadNickname("Arizona State @ Arizona Arizona +3", ["arizona state", "arizona"]),
      "arizona"
    );

    const board: OddsGame[] = [
      {
        id: "g1",
        sportKey: "basketball_nba",
        homeTeam: THUNDER,
        awayTeam: PISTONS,
        commenceTime: "2026-12-23T01:00:00Z",
        bookmakers: [
          {
            key: "draftkings",
            title: "DraftKings",
            markets: [
              { key: "h2h", outcomes: [{ name: THUNDER, price: -150 }, { name: PISTONS, price: 130 }] },
              { key: "spreads", outcomes: [{ name: THUNDER, price: -110, point: -1.5 }, { name: PISTONS, price: -110, point: 1.5 }] },
            ],
          },
        ],
      },
    ];
    const getOdds = async (sportKey: string) => board.filter((g) => g.sportKey === sportKey);
    const resolve = async (text: string) => {
      const [p] = parseCatalog(text, []).picks;
      if (!p) return { parsed: null };
      const r = await resolveGameAndOdds({ ...p, raw: p.raw ?? text }, getOdds, { retryOnMiss: false });
      return { betType: p.betType, game: r.matched ? r.awayTeam + " @ " + r.homeTeam : null, side: r.pickedSide };
    };
    expect(
      "Daily Ref: NBA Pistons @ Thunder Thunder -1.5 -> Thunder's side recorded",
      await resolve("Daily Ref\nNBA Pistons @ Thunder Thunder -1.5 -110 1u"),
      { betType: "SPREAD", game: "Detroit Pistons @ Oklahoma City Thunder", side: "HOME" }
    );
    expect(
      "NBA Pistons @ Thunder Pistons ML -> Pistons' side recorded",
      await resolve("Daily Ref\nNBA Pistons @ Thunder Pistons ML 1u"),
      { betType: "MONEYLINE", game: "Detroit Pistons @ Oklahoma City Thunder", side: "AWAY" }
    );
    expect(
      "NBA Pistons @ Thunder -1.5 -> still no side",
      (await resolve("Daily Ref\nNBA Pistons @ Thunder -1.5 1u")).side,
      null
    );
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
