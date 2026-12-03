// Parity test for the Parlay slip's state check (getSlipPickStatesAction). It used
// to load each league's whole board (getLiveBoardData: every one of the user's
// picks in the board window) and look its slip picks up in it (picksOnBoards). It
// now loads the board's games only (getLiveBoardGames) and places the slip's own
// rows on them (slipPicksOnGameBoards). Both are run here on ONE set of board
// games and ONE DB fixture, and must agree:
//   - per pending slip pick: the board game it lands on (id, kickoff, feed status),
//     or absent for both;
//   - the action's whole answer (slipPickStatesFrom) built from each.
// Each placement is also checked against a hand-written expectation, so a fixture
// that matched nothing on either side can't pass.
//
// Cases: pending (preview), live, final and postponed games; a pick stored in the
// reverse orientation; the same matchup twice a few hours apart (nearest card); a
// pick whose game is missing from the board; a pick past the drift window; a pick
// reached by nickname only, (a) while another of the user's picks names that
// card's teams - the board's fallback never runs, so it is on NO card - and (b)
// while only ANOTHER user's pick does (so it stays on the card); a graded slip
// pick (never placed).
//
// The board games are built here, not fetched: getLiveBoardGames is the same code
// on both sides (old: getLiveBoardData = getLiveBoardGames + getPicksForGames).
//
// DB-backed and WRITING: every id is prefixed `__SlipState__` and deleted by exact
// id at the end. Refuses to run unless DATABASE_URL points at localhost.
//   npx tsx src/server/data/slip-state-board-parity-acceptance-test.ts
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { pickCategory, PICK_CATEGORY_VERSION } from "@/server/data/stats";
import { assembleLiveBoardData, type LiveBoardGames } from "@/server/data/live-board-picks";
import { getPicksForGames, cardHasTeamNamedPick } from "@/server/data/picks";
import {
  getOwnedSlipPickRows,
  picksOnBoards,
  slipPicksOnGameBoards,
  slipPickStatesFrom,
  type SlipBoardGame,
} from "@/server/data/parlay-slip-picks";
import type { OddsGame, ScoreGame } from "@/server/data/odds";
import type { GameLiveState } from "@/lib/parlay/game-progress";

function hostOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "";
  }
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostOf(process.env.DATABASE_URL))) {
  console.log("SKIP: DATABASE_URL is not a local database - this test writes fixtures and only runs against localhost/127.0.0.1.");
  process.exit(0);
}

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const PREFIX = "__SlipState__";
const KEY = "basketball_nba";
const LABEL = "NBA";
const H = 3600000;
const NOW = Date.now();
// A fixed hour so every run sees the same shape; the cards straddle "now".
const T = Math.floor(NOW / H) * H + 3 * H;

const created = { users: [] as string[], cappers: [] as string[], picks: [] as string[], sports: [] as string[] };

const card = (id: string, away: string, home: string, atMs: number): OddsGame => ({
  id: PREFIX + id,
  sportKey: KEY,
  homeTeam: home,
  awayTeam: away,
  commenceTime: new Date(atMs).toISOString(),
  bookmakers: [],
});
const score = (g: OddsGame, status: ScoreGame["status"]): ScoreGame => ({
  id: g.id + "-feed",
  homeTeam: g.homeTeam,
  awayTeam: g.awayTeam,
  status,
  scores: status === "preview" || status === "postponed" ? null : [{ name: g.homeTeam, score: "50" }, { name: g.awayTeam, score: "48" }],
  commenceTime: g.commenceTime,
  inningHalf: null,
  inningOrdinal: null,
  innings: null,
});

const ODDS: OddsGame[] = [
  card("preview", "New York Knicks", "Boston Celtics", T),
  card("live", "Golden State Warriors", "Los Angeles Lakers", T - 4 * H),
  card("final", "Chicago Bulls", "Miami Heat", T - 7 * H),
  card("postponed", "Denver Nuggets", "Phoenix Suns", T + H),
  card("pair-early", "Indiana Pacers", "Milwaukee Bucks", T),
  card("pair-late", "Indiana Pacers", "Milwaukee Bucks", T + 3 * H),
  card("nick-blocked", "Brooklyn Nets", "Atlanta Hawks", T + 2 * H),
  card("nick-open", "Utah Jazz", "Sacramento Kings", T + 2 * H),
];
const BOARD: LiveBoardGames = {
  odds: ODDS,
  scores: [
    score(ODDS[0], "preview"),
    score(ODDS[1], "live"),
    score(ODDS[2], "final"),
    score(ODDS[3], "postponed"),
    score(ODDS[4], "preview"),
    score(ODDS[5], "preview"),
    score(ODDS[6], "preview"),
    score(ODDS[7], "preview"),
  ],
  cards: ODDS.map((g) => ({ homeTeam: g.homeTeam, awayTeam: g.awayTeam, commenceTime: new Date(g.commenceTime), gameNumber: null })),
};

type Row = { id: string; home: string; away: string; detail: string; at: number; status?: Prisma.PickCreateManyInput["status"]; user?: "other" };
// `slip: false` rows are the rest of the user's window (and another user's): read
// by the board, never on the slip.
const SLIP: (Row & { expect: string | null })[] = [
  { id: "p-preview", home: "Boston Celtics", away: "New York Knicks", detail: "Boston Celtics ML", at: T, expect: "preview" },
  { id: "p-live-reversed", home: "Golden State Warriors", away: "Los Angeles Lakers", detail: "Golden State Warriors +4.5", at: T - 4 * H, expect: "live" },
  { id: "p-final", home: "Miami Heat", away: "Chicago Bulls", detail: "Over 221.5", at: T - 7 * H, expect: "final" },
  { id: "p-postponed", home: "Phoenix Suns", away: "Denver Nuggets", detail: "Denver Nuggets ML", at: T + H, expect: "postponed" },
  { id: "p-pair-late", home: "Milwaukee Bucks", away: "Indiana Pacers", detail: "Milwaukee Bucks -3", at: T + 2.5 * H, expect: "pair-late" },
  { id: "p-pair-early", home: "Milwaukee Bucks", away: "Indiana Pacers", detail: "Indiana Pacers +3", at: T + 0.5 * H, expect: "pair-early" },
  { id: "p-missing", home: "San Antonio Spurs", away: "Houston Rockets", detail: "San Antonio Spurs ML", at: T, expect: null },
  { id: "p-past-drift", home: "Boston Celtics", away: "New York Knicks", detail: "Under 230", at: T + 6 * H + 60000, expect: null },
  // Stored teams are raw text (match no card exactly); the bet detail names both teams,
  // so the card's nickname phrase - whichever findTeamNickname picks - is in it.
  { id: "p-nick-blocked", home: "ATL", away: "BKN", detail: "Hawks vs Nets Over 228", at: T + 2 * H, expect: null },
  { id: "p-nick-open", home: "SAC", away: "UTA", detail: "Sacramento Kings vs Utah Jazz: Kings ML", at: T + 2 * H, expect: "nick-open" },
];
const GRADED_ON_SLIP: Row = { id: "p-graded", home: "Boston Celtics", away: "New York Knicks", detail: "Boston Celtics -5", at: T, status: "WIN" };
const NOT_ON_SLIP: Row[] = [
  // Names the Hawks/Nets card's teams: on the board, the card's nickname fallback never runs.
  { id: "w-hawks-named", home: "Atlanta Hawks", away: "Brooklyn Nets", detail: "Atlanta Hawks ML", at: T + 2 * H },
  // Another user's team-named pick on the Kings/Jazz card: not in this user's window.
  { id: "w-other-user-kings", home: "Sacramento Kings", away: "Utah Jazz", detail: "Utah Jazz +2", at: T + 2 * H, user: "other" },
  // More of the window, on cards the slip also uses.
  { id: "w-celtics", home: "Boston Celtics", away: "New York Knicks", detail: "Over 219", at: T },
  { id: "w-lakers", home: "Los Angeles Lakers", away: "Golden State Warriors", detail: "Los Angeles Lakers ML", at: T - 4 * H, status: "PENDING" },
];

async function sportId(name: string) {
  const existing = await prisma.sport.findUnique({ where: { name } });
  if (existing) return existing.id;
  const s = await prisma.sport.create({ data: { name } });
  created.sports.push(s.id);
  return s.id;
}

function pickRow(r: Row, userId: string, capperId: string, sport: string): Prisma.PickCreateManyInput {
  const id = PREFIX + r.id;
  created.picks.push(id);
  const status = r.status ?? "PENDING";
  const base = {
    betType: "MONEYLINE" as const,
    period: "FULL_GAME" as const,
    betDetail: r.detail,
    odds: -110,
    line: null,
    pickedSide: null,
    mlFavoredSide: null,
    oddsSource: "STATED" as const,
    propMarket: null,
  };
  return {
    id,
    userId,
    capperId,
    sportId: sport,
    homeTeam: r.home,
    awayTeam: r.away,
    ...base,
    units: 1,
    datePosted: new Date(r.at - H),
    gameTime: new Date(r.at),
    status,
    gradedAt: status === "PENDING" ? null : new Date(r.at + 4 * H),
    category: pickCategory({ ...base, sportName: LABEL }),
    categoryVersion: PICK_CATEGORY_VERSION,
  };
}

async function main() {
  const nba = await sportId(LABEL);
  const userId = PREFIX + "user";
  const otherUserId = PREFIX + "other-user";
  for (const id of [userId, otherUserId]) {
    await prisma.user.create({ data: { id, supabaseId: id + "-sb", email: id + "@example.invalid" } });
    created.users.push(id);
  }
  const capperId = PREFIX + "capper";
  const otherCapperId = PREFIX + "other-capper";
  await prisma.capper.create({ data: { id: capperId, userId, name: PREFIX + "Capper", source: "OTHER" } });
  await prisma.capper.create({ data: { id: otherCapperId, userId: otherUserId, name: PREFIX + "Other", source: "OTHER" } });
  created.cappers.push(capperId, otherCapperId);

  await prisma.pick.createMany({
    data: [...SLIP, GRADED_ON_SLIP, ...NOT_ON_SLIP].map((r) =>
      r.user === "other" ? pickRow(r, otherUserId, otherCapperId, nba) : pickRow(r, userId, capperId, nba)
    ),
  });

  const slipIds = [...SLIP, GRADED_ON_SLIP].map((r) => PREFIX + r.id);
  const rows = await getOwnedSlipPickRows(userId, slipIds);
  check("fixture: every slip row reads back", rows.length === slipIds.length, `${rows.length}/${slipIds.length}`);
  const pending = rows.filter((r) => r.status === "PENDING");

  // ---- old: the whole board (window read + matching), then picksOnBoards ----
  const matched = await getPicksForGames(userId, LABEL, BOARD.cards);
  const fullBoard = assembleLiveBoardData(BOARD, matched, KEY, LABEL);
  const oldPicks = picksOnBoards([{ key: KEY, label: LABEL, board: fullBoard }], pending.map((r) => r.id));
  const oldOnBoard = new Map<string, SlipBoardGame>();
  for (const [id, p] of oldPicks) oldOnBoard.set(id, { gameId: p.gameId, gameTime: p.gameTime, gameStatus: p.gameStatus ?? null });
  check(
    "old board read the rest of the window too",
    matched.flat().some((p) => p.id === PREFIX + "w-hawks-named") && matched.flat().some((p) => p.id === PREFIX + "w-celtics")
  );

  // ---- new: games only, the slip's own rows placed on them ----
  let teamNamedChecks = 0;
  const newOnBoard = await slipPicksOnGameBoards([{ key: KEY, label: LABEL, board: BOARD }], pending, (label, c) => {
    teamNamedChecks++;
    return cardHasTeamNamedPick(userId, label, c);
  });

  for (const r of SLIP) {
    const id = PREFIX + r.id;
    const o = oldOnBoard.get(id) ?? null;
    const n = newOnBoard.get(id) ?? null;
    check(`${r.id}: new placement === old`, JSON.stringify(o) === JSON.stringify(n), `old=${JSON.stringify(o)} new=${JSON.stringify(n)}`);
    const want = r.expect === null ? null : PREFIX + r.expect;
    check(`${r.id}: on ${r.expect ?? "no card"}`, (n?.gameId ?? null) === want, `got ${n?.gameId ?? "none"}`);
  }
  check("graded slip pick is never placed", !newOnBoard.has(PREFIX + GRADED_ON_SLIP.id) && !oldOnBoard.has(PREFIX + GRADED_ON_SLIP.id));
  check("feed status carried: live / final / postponed", newOnBoard.get(PREFIX + "p-live-reversed")?.gameStatus === "live" && newOnBoard.get(PREFIX + "p-final")?.gameStatus === "final" && newOnBoard.get(PREFIX + "p-postponed")?.gameStatus === "postponed");
  check("kickoff is the card's, not the pick's", newOnBoard.get(PREFIX + "p-pair-late")?.gameTime === ODDS[5].commenceTime);
  check("team-named check asked only for the two nickname cards", teamNamedChecks === 2, `asked ${teamNamedChecks}`);

  // ---- the action's whole answer ----
  const liveStates = new Map<string, GameLiveState>([[PREFIX + "live", { kind: "fixture" } as unknown as GameLiveState]]);
  const now = new Date(NOW);
  const oldStates = slipPickStatesFrom(rows, oldOnBoard, liveStates, now);
  const newStates = slipPickStatesFrom(rows, newOnBoard, liveStates, now);
  check("action answer identical (every slip pick)", JSON.stringify(oldStates) === JSON.stringify(newStates), `old=${JSON.stringify(oldStates)}\nnew=${JSON.stringify(newStates)}`);
  check("live pick carries its live state", newStates[PREFIX + "p-live-reversed"]?.liveState != null);
  check("final game reads as over", newStates[PREFIX + "p-final"]?.over === true);
  check("missing game: kickoff falls back to the row's own future time", newStates[PREFIX + "p-missing"]?.kickoff === new Date(T).toISOString() && newStates[PREFIX + "p-missing"]?.gameStatus === null);
}

main()
  .catch((e) => {
    console.error(e);
    failures++;
  })
  .finally(async () => {
    const picks = (await prisma.pick.deleteMany({ where: { id: { in: created.picks } } })).count;
    const cappers = (await prisma.capper.deleteMany({ where: { id: { in: created.cappers } } })).count;
    const users = (await prisma.user.deleteMany({ where: { id: { in: created.users } } })).count;
    const sports = created.sports.length ? (await prisma.sport.deleteMany({ where: { id: { in: created.sports } } })).count : 0;
    console.log(`cleanup: ${picks} picks, ${cappers} cappers, ${users} users, ${sports} sports`);
    await prisma.$disconnect();
    if (failures > 0) {
      console.log(`${failures} FAILURE(S)`);
      process.exit(1);
    }
    console.log("All slip state parity checks passed.");
  });
