// The /picks ledger's row model, built from a loaded pick. Shared by the page
// (its date window) and loadOlderPicksAction (older rows), so an older row
// reads exactly like a row on the first page.
import { finalMatchupText, matchupText } from "@/lib/matchup-label";
import type { LedgerRow, MlpLedgerLeg } from "@/components/picks/pick-ledger";
import { prisma } from "@/lib/prisma";
import { buildPickLabel, capperInitials, formatLegOdds, formatOdds, marketTag, pickPhase, winUnits, type GameFeedStatus, type LedgerPickInput, type PickPhase } from "@/lib/pick-display";
import type { getFilteredPicksForUser } from "@/server/data/picks";
import { evBadgeData } from "@/lib/ev-badge";

export type LedgerSourcePick = Awaited<ReturnType<typeof getFilteredPicksForUser>>[number] & {
  capper: { name: string };
  sport: { name: string };
};

export type LedgerPick<P extends LedgerSourcePick = LedgerSourcePick> = LedgerPickInput & { source: P; phase: PickPhase };

export function fmtUnits(n: number): string {
  return String(Math.round(n * 100) / 100);
}

export function toLedgerPick<P extends LedgerSourcePick>(
  p: P,
  ctx: {
    now: Date;
    finalScores: Map<string, { home: number; away: number }>;
    feedStatuses: Map<string, { status: GameFeedStatus; score: { home: string; away: string } | null }>;
  }
): LedgerPick<P> {
  return {
    id: p.id,
    capperId: p.capperId,
    sportName: p.sport.name,
    homeTeam: p.homeTeam,
    awayTeam: p.awayTeam,
    betType: p.betType,
    betDetail: p.betDetail,
    line: p.line,
    period: p.period,
    pickedSide: p.pickedSide,
    odds: p.odds,
    status: p.status,
    gameTime: p.gameTime,
    category: p.category,
    phase: pickPhase({
      status: p.status,
      gameTime: p.gameTime,
      now: ctx.now,
      hasFinalResult: ctx.finalScores.has(p.id),
      feedStatus: ctx.feedStatuses.get(p.id)?.status ?? null,
    }),
    source: p,
  };
}

// The legs of the MLP picks (lib/mlp.ts) among these rows, for their expandable leg list. ONE read, and none at all
// when no row is an MLP. Only the columns a leg row shows; a few rows per MLP.
export async function loadMlpLegs(picks: { id: string; betType: string }[]): Promise<Map<string, MlpLedgerLeg[]>> {
  const ids = picks.filter((p) => p.betType === "MLP").map((p) => p.id);
  const out = new Map<string, MlpLedgerLeg[]>();
  if (ids.length === 0) return out;
  const legs = await prisma.leg.findMany({
    where: { pickId: { in: ids } },
    select: {
      id: true,
      pickId: true,
      homeTeam: true,
      awayTeam: true,
      betType: true,
      betDetail: true,
      line: true,
      period: true,
      pickedSide: true,
      odds: true,
      status: true,
      gameTime: true,
      sport: { select: { name: true } },
    },
    orderBy: [{ pickId: "asc" }, { legIndex: "asc" }],
  });
  for (const l of legs) {
    const row: MlpLedgerLeg = {
      id: l.id,
      sportName: l.sport.name,
      // The label never reads odds; a leg with no recorded price (null) is shown "—" in oddsText below.
      label: buildPickLabel({ ...l, odds: l.odds ?? 0, id: l.id, capperId: "", sportName: l.sport.name, category: null }),
      tag: marketTag({ betType: l.betType, period: l.period, sportName: l.sport.name, betDetail: l.betDetail }),
      matchup: matchupText(l.sport.name, l.awayTeam, l.homeTeam),
      oddsText: formatLegOdds(l.odds),
      status: l.status,
    };
    const list = out.get(l.pickId!) ?? [];
    list.push(row);
    out.set(l.pickId!, list);
  }
  return out;
}

export function toLedgerRow(
  lp: LedgerPick,
  ctx: {
    capperRecords: Map<string, { wins: number; losses: number }>;
    finalScores: Map<string, { home: number; away: number }>;
    feedStatuses: Map<string, { status: GameFeedStatus; score: { home: string; away: string } | null }>;
    consensus: string | null;
    consensusHref: string | null;
    // loadMlpLegs' result; an MLP row without it shows no leg list.
    mlpLegs?: Map<string, MlpLedgerLeg[]>;
    // The signed-in user: a row of anyone else's (the source's pick on a private client's ledger, viewer-scope.ts) is
    // read-only - no grade or delete menu. Omitted: every row is the user's own.
    viewerId?: string;
  }
): LedgerRow {
  // userId is read only for a private client (picks.ts CLIENT_FILTERED_PICK_SELECT); absent = the viewer's own row.
  const readOnly = ctx.viewerId !== undefined && lp.source.userId !== undefined && lp.source.userId !== ctx.viewerId;
  if (lp.source.betType === "MLP") return { ...toMlpLedgerRow(lp, ctx), ...(readOnly ? { readOnly } : {}) };
  const p = lp.source;
  const rec = ctx.capperRecords.get(p.capperId);
  const score = ctx.finalScores.get(p.id);
  const liveScore = ctx.feedStatuses.get(p.id)?.score ?? null;
  const decidedUnits =
    p.status === "WIN"
      ? "+" + fmtUnits(winUnits(p.units, p.odds)) + "u"
      : p.status === "LOSS"
        ? "-" + fmtUnits(p.units) + "u"
        : null;
  return {
    id: p.id,
    ...(readOnly ? { readOnly } : {}),
    sportName: p.sport.name,
    gameTimeIso: p.gameTime.toISOString(),
    label: buildPickLabel(lp),
    tag: marketTag({ betType: p.betType, period: p.period, sportName: p.sport.name, betDetail: p.betDetail }),
    capperId: p.capperId,
    capperName: p.capper.name,
    capperInitials: capperInitials(p.capper.name),
    capperRecord: rec ? rec.wins + "-" + rec.losses : null,
    matchup: score
      ? finalMatchupText(p.sport.name, p.awayTeam, p.homeTeam, score)
      : matchupText(p.sport.name, p.awayTeam, p.homeTeam),
    teams: { away: p.awayTeam, home: p.homeTeam, score: score ? { away: score.away, home: score.home } : null },
    oddsText: formatOdds(p.odds),
    unitsText: fmtUnits(p.units) + "u",
    phase: lp.phase,
    currentStatus: p.status,
    liveScore: liveScore ? liveScore.away + "-" + liveScore.home : null,
    resultUnitsText: decidedUnits,
    consensus: ctx.consensus,
    consensusHref: ctx.consensusHref,
    enteredLive: p.enteredLive,
    ev: evBadgeData(p),
  };
}

// An MLP's row: "MLP · N legs", the line as written where a single pick shows its game, its price and units, and its
// legs (with their own results and grade buttons) when opened. On no game: no score, no consensus.
function toMlpLedgerRow(
  lp: LedgerPick,
  ctx: { capperRecords: Map<string, { wins: number; losses: number }>; mlpLegs?: Map<string, MlpLedgerLeg[]> }
): LedgerRow {
  const p = lp.source;
  const rec = ctx.capperRecords.get(p.capperId);
  const decidedUnits =
    p.status === "WIN" ? "+" + fmtUnits(winUnits(p.units, p.odds)) + "u" : p.status === "LOSS" ? "-" + fmtUnits(p.units) + "u" : null;
  return {
    id: p.id,
    sportName: p.sport.name,
    gameTimeIso: p.gameTime.toISOString(),
    label: buildPickLabel(lp),
    tag: "MLP",
    capperId: p.capperId,
    capperName: p.capper.name,
    capperInitials: capperInitials(p.capper.name),
    capperRecord: rec ? rec.wins + "-" + rec.losses : null,
    matchup: p.betDetail ?? "",
    oddsText: formatOdds(p.odds),
    unitsText: fmtUnits(p.units) + "u",
    phase: lp.phase,
    currentStatus: p.status,
    liveScore: null,
    resultUnitsText: decidedUnits,
    consensus: null,
    consensusHref: null,
    enteredLive: false,
    ev: null,
    mlpLegs: ctx.mlpLegs?.get(p.id) ?? [],
  };
}
