import type { OddsGame, ScoreGame } from "@/server/data/odds";
import { teamScore } from "@/components/live/live-scoreboard-ordering";
import { resultsMeter, type MeterGame } from "@/lib/results-meter";

// The Games list's results meter, always under its header: how the active league's finished games
// today went against the board's own spread and total (lib/results-meter.ts). Fed the same games
// and scores as the Finals chip (todaysFinalGames), so it costs no read and moves on the next score
// poll after a game goes Final. Reads 0 with empty bars until the first game ends.

function SplitBar({ left, right, leftColor, rightColor, label }: { left: number; right: number; leftColor: string; rightColor: string; label: string }) {
  const total = left + right;
  const pct = total > 0 ? Math.round((left / total) * 100) : 0;
  return (
    <div role="img" aria-label={label} className="flex h-2.5 min-w-0 gap-[2px] overflow-hidden rounded-full">
      {total === 0 ? (
        <span className="h-full w-full rounded-full bg-slate-900/[0.08] dark:bg-white/10" />
      ) : (
        <>
          {left > 0 && <span className={"h-full rounded-l-full " + (right === 0 ? "rounded-r-full " : "") + leftColor} style={{ width: pct + "%" }} />}
          {right > 0 && <span className={"h-full flex-1 rounded-r-full " + (left === 0 ? "rounded-l-full " : "") + rightColor} />}
        </>
      )}
    </div>
  );
}

function Side({ count, label, sub, align }: { count: number; label: string; sub?: string; align: "left" | "right" }) {
  return (
    <div className={"shrink-0 whitespace-nowrap leading-tight " + (align === "right" ? "text-right" : "")}>
      <div className="text-[13px] font-bold text-foreground">
        {align === "left" ? (
          <>
            <span className="text-[15px] tabular-nums">{count}</span> {label}
          </>
        ) : (
          <>
            {label} <span className="text-[15px] tabular-nums">{count}</span>
          </>
        )}
      </div>
      {sub && <div className="text-[10.5px] font-medium text-[#55607a] dark:text-muted-foreground">{sub}</div>}
    </div>
  );
}

export function ResultsMeter({ finals, activeSport }: { finals: { game: OddsGame; score: ScoreGame | undefined }[]; activeSport: string }) {
  const games: MeterGame[] = finals.map(({ game, score }) => ({
    game,
    homeScore: Number(teamScore(score, game.homeTeam, activeSport) ?? NaN),
    awayScore: Number(teamScore(score, game.awayTeam, activeSport) ?? NaN),
  }));
  const m = resultsMeter(games);

  return (
    <div className="live-card rounded-xl border px-2.5 pb-2 pt-2.5" data-results-meter>
      <div className="flex items-center gap-2.5 px-1 pb-2">
        <span className="text-[28px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-foreground">{m.games}</span>
        <span className="text-[12.5px] font-medium text-[#55607a] dark:text-muted-foreground">Completed games today</span>
      </div>

      <div className="mb-1 grid grid-cols-[3px_auto_minmax(0,1fr)_auto_3px] items-center gap-2 rounded-lg bg-[#f4f7fd] py-2 dark:bg-white/5">
        <span aria-hidden="true" className="h-[18px] w-[3px] rounded-full bg-green-500" />
        <Side count={m.over} label="Over" align="left" />
        <SplitBar left={m.over} right={m.under} leftColor="bg-[#2266f4]" rightColor="bg-[#93c3fa]" label={m.over + " over, " + m.under + " under"} />
        <Side count={m.under} label="Under" align="right" />
        <span aria-hidden="true" className="h-[18px] w-[3px] rounded-full bg-red-500" />
      </div>

      <div className="grid grid-cols-[3px_auto_minmax(0,1fr)_auto_3px] items-center gap-2 rounded-lg bg-[#f8fafe] py-1.5 dark:bg-white/[0.03]">
        <span aria-hidden="true" />
        <Side count={m.favCovered} label="Fav" sub="covered" align="left" />
        <SplitBar
          left={m.favCovered}
          right={m.dogCovered}
          leftColor="bg-[#1a3a8f] dark:bg-[#3b5fc4]"
          rightColor="bg-[#f0620e]"
          label={m.favCovered + " favorites covered, " + m.dogCovered + " underdogs covered"}
        />
        <Side count={m.dogCovered} label="Dog" sub="covered" align="right" />
        <span aria-hidden="true" />
      </div>

      <div className="mx-1 mt-1.5 grid grid-cols-[minmax(0,1fr)_1px_auto] items-center gap-3 border-t border-[#e6ebf4] pt-2 dark:border-border">
        <div className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#eef3fd] text-[#2563eb] dark:bg-brand-500/15 dark:text-brand-300">
            <svg viewBox="0 0 24 24" className="h-[14px] w-[14px]" fill="currentColor">
              <ellipse cx="6" cy="10" rx="2.2" ry="2.8" />
              <ellipse cx="10" cy="6.2" rx="2.2" ry="2.9" />
              <ellipse cx="14.4" cy="6.2" rx="2.2" ry="2.9" />
              <ellipse cx="18.3" cy="10" rx="2.2" ry="2.8" />
              <path d="M12.2 11.2c-2.6 0-5.6 3.3-5.6 5.7 0 1.7 1.3 2.6 2.9 2.6 1.2 0 1.8-.6 2.7-.6s1.5.6 2.7.6c1.6 0 2.9-.9 2.9-2.6 0-2.4-3-5.7-5.6-5.7z" />
            </svg>
          </span>
          <span className="min-w-0 text-[11.5px] font-medium leading-tight text-[#55607a] dark:text-muted-foreground">Underdogs won outright</span>
          <span className="ml-auto pl-1.5 text-[15px] font-extrabold tabular-nums text-foreground">{m.dogWon}</span>
        </div>
        <span aria-hidden="true" className="h-6 w-px bg-[#e3e8f2] dark:bg-border" />
        <div className="flex items-center gap-1.5">
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#f1effd] text-[#6d4ee8] dark:bg-violet-500/15 dark:text-violet-300">
            <svg viewBox="0 0 24 24" className="h-[14px] w-[14px]" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round">
              <path d="M6 9.5h12M6 14.5h12" />
            </svg>
          </span>
          <span className="text-[11.5px] font-medium text-[#55607a] dark:text-muted-foreground">Pushes</span>
          <span className="pl-1.5 text-[15px] font-extrabold tabular-nums text-foreground">{m.pushes}</span>
        </div>
      </div>
    </div>
  );
}
