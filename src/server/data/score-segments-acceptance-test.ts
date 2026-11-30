// Per-period segments and the read time on the score feed: ESPN's
// competitors[].linescores and MLB's innings both become ScoreGame.segments
// ({home, away} per period, the shape lib/settle.ts reads), partial or missing
// linescores never throw or invent a score, and browsers get fetchedAt.
// fetch is mocked; no network, no database. The ESPN linescore shape is the
// scoreboard's own, read from real finals on 2026-11-30.
// Run: npx tsx src/server/data/score-segments-acceptance-test.ts
// Exits non-zero if any assertion fails.
import {
  fetchLiveScoresUncached,
  getMlbLiveScores,
  getNbaLiveScores,
  segmentsFromEspnLinescores,
  segmentsFromInnings,
  toClientScores,
} from "./odds";
import { provisionalOutcome, segmentFromLinescore, type SettleSpec } from "@/lib/settle";
import { mirrorScoreGame } from "@/lib/score-orientation";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}  (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  if (!pass) failures++;
}

const line = (...points: number[]) => points.map((value, i) => ({ value, displayValue: String(value), period: i + 1 }));

function event(id: string, state: "pre" | "in" | "post", home: unknown, away: unknown) {
  const side = (homeAway: string, name: string, linescores: unknown) => ({
    homeAway,
    team: { displayName: name },
    score: state === "pre" ? "0" : "50",
    ...(linescores === undefined ? {} : { linescores }),
  });
  return {
    id,
    date: new Date(Date.now() - 3600000).toISOString(),
    status: {
      period: state === "pre" ? 0 : 3,
      displayClock: "5:00",
      type: { state, completed: state === "post", name: state === "post" ? "STATUS_FINAL" : state === "in" ? "STATUS_IN_PROGRESS" : "STATUS_SCHEDULED" },
    },
    competitions: [{ competitors: [side("home", "Home " + id, home), side("away", "Away " + id, away)] }],
  };
}

const ESPN = {
  events: [
    event("full", "post", line(29, 29, 20, 41), line(36, 20, 32, 36)),
    event("live", "in", line(25, 30, 4), line(22, 28, 7)),
    event("lopsided", "in", line(25, 30, 4), line(22, 28)),
    event("none", "in", undefined, undefined),
    event("empty", "in", [], []),
    event("oneside", "in", line(10), undefined),
    event("junk", "in", [{ value: 12 }, {}, { value: 9 }], line(8, 7, 6)),
    event("display", "post", [{ displayValue: "14" }, { displayValue: "7" }], [{ displayValue: "3" }, { displayValue: "10" }]),
    event("pre", "pre", line(0), line(0)),
  ],
};

const inning = (num: number, home?: number, away?: number) => ({
  num,
  home: home === undefined ? {} : { runs: home },
  away: away === undefined ? {} : { runs: away },
});

const MLB = {
  dates: [
    {
      games: [
        {
          gamePk: 1,
          gameDate: new Date(Date.now() - 3600000).toISOString(),
          status: { abstractGameState: "Live", detailedState: "In Progress" },
          teams: { home: { team: { id: 111, name: "Boston Red Sox" }, score: 3 }, away: { team: { id: 147, name: "New York Yankees" }, score: 2 } },
          linescore: { inningState: "Top", currentInningOrdinal: "6th", innings: [inning(1, 1, 0), inning(2, 0, 0), inning(3, 2, 0), inning(4, 0, 2), inning(5, 0, 0), inning(6, undefined, 0)] },
        },
        {
          gamePk: 2,
          gameDate: new Date(Date.now() + 3600000).toISOString(),
          status: { abstractGameState: "Preview", detailedState: "Scheduled" },
          teams: { home: { team: { id: 112, name: "Chicago Cubs" } }, away: { team: { id: 138, name: "St. Louis Cardinals" } } },
        },
      ],
    },
  ],
};

async function main() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const body = String(input).includes("statsapi.mlb.com") ? MLB : ESPN;
    return { ok: true, json: async () => body } as Response;
  }) as typeof fetch;

  try {
    // ---- ESPN ----
    const nba = await getNbaLiveScores();
    const seg = (id: string) => nba.find((g) => g.id === id)!.segments;
    check("full linescore: one {home, away} per quarter", seg("full"), [
      { home: 29, away: 36 },
      { home: 29, away: 20 },
      { home: 20, away: 32 },
      { home: 41, away: 36 },
    ]);
    check("in progress: the current quarter's score so far is included", seg("live"), [
      { home: 25, away: 22 },
      { home: 30, away: 28 },
      { home: 4, away: 7 },
    ]);
    check("one side a period behind: only the periods both sides have", seg("lopsided"), [
      { home: 25, away: 22 },
      { home: 30, away: 28 },
    ]);
    check("no linescores yet -> null", seg("none"), null);
    check("empty linescores -> null", seg("empty"), null);
    check("one side missing -> null", seg("oneside"), null);
    check("an unreadable entry ends the list (later periods are not shifted into its place)", seg("junk"), [{ home: 12, away: 8 }]);
    check("displayValue is read when value is absent", seg("display"), [
      { home: 14, away: 3 },
      { home: 7, away: 10 },
    ]);
    check("preview game -> null", seg("pre"), null);
    check("ESPN rows still carry no innings", nba.every((g) => g.innings === null), true);
    check("malformed inputs never throw", [segmentsFromEspnLinescores(null, null), segmentsFromEspnLinescores("x", []), segmentsFromEspnLinescores([null], [null])], [null, null, null]);

    // The shape is the one the settlement code reads.
    const full = nba.find((g) => g.id === "full")!;
    check("segmentFromLinescore reads it (first half)", segmentFromLinescore("FIRST_HALF", "basketball_nba", full.segments!, { home: 119, away: 124 }), { home: 58, away: 56 });
    const q4: SettleSpec = { betType: "MONEYLINE", period: "FOURTH_QUARTER", line: null, side: "HOME", totalSide: null, nrfi: null };
    const partial = segmentFromLinescore("FOURTH_QUARTER", "basketball_nba", seg("live")!, { home: 59, away: 57 });
    check("a quarter not in the linescore yet stays PENDING", provisionalOutcome(q4, partial, { status: "live", sportKey: "basketball_nba", currentPeriod: 3, score: { home: 59, away: 57 } }), "PENDING");

    // ---- MLB ----
    const mlb = await getMlbLiveScores();
    check("MLB segments come from innings; a half not batted yet is 0 so far", mlb[0].segments, [
      { home: 1, away: 0 },
      { home: 0, away: 0 },
      { home: 2, away: 0 },
      { home: 0, away: 2 },
      { home: 0, away: 0 },
      { home: 0, away: 0 },
    ]);
    check("MLB innings are unchanged (the unbatted half stays null)", mlb[0].innings?.[5], { num: 6, home: null, away: { runs: 0 } });
    check("MLB preview: innings and segments null", [mlb[1].innings, mlb[1].segments], [null, null]);
    check("F5 from MLB segments", segmentFromLinescore("FIRST_HALF", "baseball_mlb", mlb[0].segments!, { home: 3, away: 2 }), { home: 3, away: 2 });
    check("no innings -> null", [segmentsFromInnings(null), segmentsFromInnings([])], [null, null]);
    check("a gap or a blank inning ends the list", segmentsFromInnings([{ num: 1, home: { runs: 1 }, away: { runs: 0 } }, { num: 3, home: { runs: 5 }, away: { runs: 5 } }]), [{ home: 1, away: 0 }]);
    check("a blank inning ends the list", segmentsFromInnings([{ num: 1, home: null, away: null }]), null);

    // ---- reversed orientation ----
    check("mirrored game swaps segments", mirrorScoreGame({ ...mlb[0] }).segments?.[0], { home: 0, away: 1 });

    // ---- fetchedAt ----
    const before = Date.now();
    const stamped = await fetchLiveScoresUncached("basketball_nba");
    const client = toClientScores(stamped);
    check("every client row carries fetchedAt", client.length > 0 && client.every((g) => typeof g.fetchedAt === "string"), true);
    const at = Date.parse(client[0].fetchedAt!);
    check("fetchedAt is an ISO time of this read", at >= before && at <= Date.now() && new Date(at).toISOString() === client[0].fetchedAt, true);
    check("fetchedAt and segments survive JSON", JSON.parse(JSON.stringify(client[0])).fetchedAt === client[0].fetchedAt && Array.isArray(JSON.parse(JSON.stringify(client[0])).segments), true);
  } finally {
    globalThis.fetch = realFetch;
  }

  if (failures > 0) {
    console.log(`\n${failures} assertion(s) failed`);
    process.exit(1);
  }
  console.log("\nAll score segment checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
