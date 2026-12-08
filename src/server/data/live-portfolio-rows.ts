// The rows the /picks live portfolio (lib/live-portfolio.ts) settles in the
// browser, built from picks the page has already loaded: no database reads.
// Today's slate only, cancelled picks left out; each row carries just what the
// math needs, with the SettleSpec resolved here (liveSettleSpec) so side and
// total-side resolution never runs in the browser.
import type { PickedSide } from "@prisma/client";
import type { LivePortfolioRow } from "@/lib/live-portfolio";
import { winUnits } from "@/lib/settle";
import { LIVE_SPORTS } from "@/server/data/odds";
import { liveSettleSpec } from "@/server/data/grading";

export type LivePortfolioSourcePick = {
  id: string;
  units: number;
  odds: number;
  betType: string;
  betDetail: string | null;
  line: number | null;
  period: string;
  pickedSide: PickedSide | null;
  homeTeam: string;
  awayTeam: string;
  gameTime: Date;
  gameNumber: number | null;
  status: string;
  sport: { name: string };
};

const KEY_BY_LABEL = new Map(LIVE_SPORTS.map((s) => [s.label as string, s.key as string]));

function officialNet(p: LivePortfolioSourcePick): number | null {
  // Not rounded per pick: the total is rounded once, as /picks' net units are.
  if (p.status === "WIN") return winUnits(p.units, p.odds);
  if (p.status === "LOSS") return -p.units;
  if (p.status === "PUSH") return 0;
  return null;
}

export function toLivePortfolioRows(picks: LivePortfolioSourcePick[]): LivePortfolioRow[] {
  const out: LivePortfolioRow[] = [];
  for (const p of picks) {
    if (p.status === "CANCELLED") continue;
    const sportKey = KEY_BY_LABEL.get(p.sport.name) ?? null;
    out.push({
      id: p.id,
      units: p.units,
      odds: p.odds,
      betType: p.betType,
      line: p.line,
      sportKey,
      homeTeam: p.homeTeam,
      awayTeam: p.awayTeam,
      gameTimeIso: p.gameTime.toISOString(),
      gameNumber: p.gameNumber,
      status: p.status,
      netUnits: officialNet(p),
      // A graded pick's net is official; it needs no spec.
      spec:
        p.status === "PENDING"
          ? liveSettleSpec({
              betType: p.betType,
              period: p.period,
              betDetail: p.betDetail,
              homeTeam: p.homeTeam,
              awayTeam: p.awayTeam,
              line: p.line,
              pickedSide: p.pickedSide,
              sportKey,
            })
          : null,
    });
  }
  return out;
}
