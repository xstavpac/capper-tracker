import type { OddsGame, ScoreGame } from "@/server/data/odds";
import { LocalGameTime } from "@/components/local-game-time";
import { getTeamColor } from "@/lib/team-colors";
import { TeamColorBar } from "@/components/live/team-color-bar";
import { TeamMark } from "@/components/live/team-mark";
import { scoreLogos } from "@/lib/team-logo";
import type { ExpanderPick } from "@/components/live/game-picks-expander";
import { teamScore } from "@/components/live/live-scoreboard-ordering";
import { finalGameRecord, formatWinLoss, sumFinalGameRecords, type FinalGameRecord } from "@/lib/final-game-record";
import { formatSignedUnits } from "@/lib/units-extremes";

export type FinalGameEntry = { game: OddsGame; gameIndex: number; score: ScoreGame | undefined };

// The Games header's "Finals" chip: today's finished games sit behind it so a long slate's list
// stays short (orderBoardGames drops Finals from the board). Closed shows the count; open reads
// "Hide finals".
export function FinalsToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="live-finals-list"
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#d6e3fb] bg-[rgba(226,238,253,0.85)] px-3 text-[12.5px] font-semibold text-brand-700 transition-colors hover:border-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:border-border dark:bg-brand-500/15 dark:text-brand-300"
    >
      {open ? (
        <>
          Hide finals
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 15l-6-6-6 6" />
          </svg>
        </>
      ) : (
        <>
          Finals
          <span className="min-w-[18px] rounded-full bg-brand-600 px-1.5 text-center text-[10.5px] leading-[18px] text-white">{count}</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </>
      )}
    </button>
  );
}

function RecordColumn({ record }: { record: FinalGameRecord }) {
  const wl = formatWinLoss(record);
  const graded = record.wins + record.losses + record.pushes > 0;
  return (
    <div className="flex w-[74px] shrink-0 flex-col items-end justify-center gap-0.5 border-l border-[#E1E7FA] pl-2.5 text-right dark:border-border">
      {wl && <span className="text-[14px] font-semibold tabular-nums text-foreground">{wl}</span>}
      {graded && (
        <span
          className={
            "text-[12px] font-semibold tabular-nums " +
            (record.units > 0.05 ? "text-green-700 dark:text-green-400" : record.units < -0.05 ? "text-red-700 dark:text-red-400" : "text-muted-foreground")
          }
        >
          {formatSignedUnits(record.units, 1)}
        </span>
      )}
      {record.pending > 0 && <span className="text-[10.5px] text-muted-foreground">{record.pending} pending</span>}
    </div>
  );
}

// The open state: one slim row per finished game (start time, pick count, both teams with the
// winner bold and the loser greyed, and how the viewer's picks on it went), plus the combined
// record on the box's top line. Read-only rows: the board's selection only covers games still on it.
export function FinalGamesList({
  finals,
  matchedPicksByGame,
  activeSport,
}: {
  finals: FinalGameEntry[];
  matchedPicksByGame: ExpanderPick[][];
  activeSport: string;
}) {
  const rows = finals.map((entry) => ({ ...entry, record: finalGameRecord(matchedPicksByGame[entry.gameIndex] ?? []), pickCount: (matchedPicksByGame[entry.gameIndex] ?? []).length }));
  const total = sumFinalGameRecords(rows.map((r) => r.record));
  const totalWl = formatWinLoss(total);

  return (
    <div id="live-finals-list" className="live-card rounded-xl border px-3 pb-1 pt-2">
      <div className="flex items-center justify-between pb-1.5">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#5B6275] dark:text-muted-foreground">Finished today</span>
        {totalWl && (
          <span
            className={
              "text-[12px] font-semibold tabular-nums " +
              (total.units > 0.05 ? "text-green-700 dark:text-green-400" : total.units < -0.05 ? "text-red-700 dark:text-red-400" : "text-muted-foreground")
            }
          >
            {totalWl} · {formatSignedUnits(total.units, 1)}
          </span>
        )}
      </div>
      {rows.map(({ game, score, record, pickCount }) => {
        const awayRaw = teamScore(score, game.awayTeam, activeSport);
        const homeRaw = teamScore(score, game.homeTeam, activeSport);
        const away = awayRaw !== null ? Number(awayRaw) : NaN;
        const home = homeRaw !== null ? Number(homeRaw) : NaN;
        const known = Number.isFinite(away) && Number.isFinite(home) && away !== home;
        const awayWon = known && away > home;
        const homeWon = known && home > away;
        const logos = scoreLogos(score, activeSport, game);
        const teamClass = (won: boolean) => (won ? "font-bold text-foreground" : known ? "font-medium text-[#8A93A6] dark:text-muted-foreground" : "font-semibold text-foreground");
        return (
          <div key={game.id} className="flex items-stretch gap-2.5 border-t border-[#e6ecf7] py-2 dark:border-border">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="text-[11px] font-medium text-[#5B6275] dark:text-muted-foreground">
                Final · <LocalGameTime date={game.commenceTime} options={{ hour: "numeric", minute: "2-digit" }} />
                {pickCount > 0 && " · " + pickCount + " pick" + (pickCount === 1 ? "" : "s")}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <TeamMark logoUrl={logos.away} fallback={<TeamColorBar color={getTeamColor(activeSport, game.awayTeam)} />} />
                  <span className={"truncate text-[13px] " + teamClass(awayWon)}>{game.awayTeam}</span>
                </span>
                <span className={"shrink-0 text-[13px] tabular-nums " + teamClass(awayWon)}>{awayRaw ?? ""}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  <TeamMark logoUrl={logos.home} fallback={<TeamColorBar color={getTeamColor(activeSport, game.homeTeam)} />} />
                  <span className={"truncate text-[13px] " + teamClass(homeWon)}>{game.homeTeam}</span>
                </span>
                <span className={"shrink-0 text-[13px] tabular-nums " + teamClass(homeWon)}>{homeRaw ?? ""}</span>
              </div>
            </div>
            {pickCount > 0 && <RecordColumn record={record} />}
          </div>
        );
      })}
    </div>
  );
}
