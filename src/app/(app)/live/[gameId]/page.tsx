import { matchupText } from "@/lib/matchup-label";
import Link from "next/link";
import { requireUser } from "@/server/auth";
import {
  getBoardOddsForSport,
  getYesterdayOddsForSport,
  getLiveScoresForSport,
  matchScoreToGame,
  LIVE_SPORTS,
  RESOLVABLE_SPORT_KEYS,
} from "@/server/data/odds";
import { GradeDuePicks } from "@/components/picks/grade-due-picks";
import { gradeablePicks } from "@/lib/gradeable-picks";
import { getPicksForGame } from "@/server/data/picks";
import { getTeamRecordAsOf, type TeamRecord } from "@/server/data/team-record";
import { getMlbLiveGameState } from "@/server/data/live-game-state";
import { getNflLiveGameState } from "@/server/data/nfl-live-game-state";
import { LocalGameTime } from "@/components/local-game-time";
import { betTypeLabel, pickCategory } from "@/server/data/stats";
import { formatPickLabel } from "@/lib/bet-line";
import { evBadgeData } from "@/lib/ev-badge";
import { EvPickLine } from "@/components/picks/ev-pick-line";
import { classifyPickTeamGroup, shortTeamName } from "@/lib/pick-team-group";
import { getTeamColor } from "@/lib/team-colors";
import { PickStatusButtons } from "@/components/dashboard/pick-status-buttons";
import { GameHeadToHeadHeader, type HeadToHeadSide } from "@/components/live/game-head-to-head-header";
import { TeamMark } from "@/components/live/team-mark";
import { TeamLink } from "@/components/teams/team-link";
import { scoreLogos } from "@/lib/team-logo";
import { GamePicksExpander, type ExpanderPick } from "@/components/live/game-picks-expander";
import { getHeavyConsensusRate } from "@/server/data/heavy-consensus";
import { teamScore } from "@/components/live/live-scoreboard-ordering";
import { unplayedLabel } from "@/lib/feed-game-status";

function formatOdds(price: number) {
  return price > 0 ? "+" + price : String(price);
}

function findMarket(bookmaker: any, key: string) {
  return bookmaker?.markets?.find((m: any) => m.key === key);
}

// "82-64" / "82-64-1" (ties only shown when non-zero) - null when the team
// has no games in its record yet, so the header omits the line entirely
// instead of showing "0-0".
function formatRecordText(record: TeamRecord): string | null {
  if (record.gamesInRecord === 0) return null;
  return record.ties > 0 ? `${record.wins}-${record.losses}-${record.ties}` : `${record.wins}-${record.losses}`;
}

function ordinalSuffix(n: number): string {
  const j = n % 10;
  const k = n % 100;
  if (j === 1 && k !== 11) return n + "st";
  if (j === 2 && k !== 12) return n + "nd";
  if (j === 3 && k !== 13) return n + "rd";
  return n + "th";
}

// The Live board's game cards (both Feed's LiveScoreboard and Grid's
// double-click) link in here carrying their current ?sport=/?view=, so
// "Back to Live" can round-trip the user to the same sport and view they
// came from instead of falling through to live/page.tsx's own defaults
// (MLB, Grid). A page reached with no view - e.g. a bookmarked/shared
// detail-page link - has nothing to round-trip and correctly falls back to
// Grid, same as live/page.tsx itself does for a bare /live visit.
function backToLiveHref(sport: string | undefined, view: string | undefined): string {
  const params = new URLSearchParams();
  if (sport) params.set("sport", sport);
  if (view) params.set("view", view);
  const qs = params.toString();
  return "/live" + (qs ? "?" + qs : "");
}

export default async function GameDetailPage({
  params,
  searchParams,
}: {
  params: { gameId: string };
  searchParams: { sport?: string; view?: string };
}) {
  const user = await requireUser();
  const sportMeta = LIVE_SPORTS.find((s) => s.key === searchParams.sport);

  if (!sportMeta) {
    return (
      <div className="mx-auto max-w-2xl">
        <Link href={backToLiveHref(undefined, searchParams.view)} className="text-sm text-brand-600">
          &larr; Back to Live
        </Link>
        <div className="mt-4 rounded-card bg-card p-10 text-center shadow-soft">
          <p className="text-sm text-muted-foreground">Missing or unknown sport.</p>
        </div>
      </div>
    );
  }

  const odds = await getBoardOddsForSport(sportMeta.key);
  // Today's snapshot first; then last night's, which is where a game the board
  // carried over past midnight ET lives (see getLiveBoardData). Without the
  // fallback every carried-over card on /live linked to the "isn't in today's
  // odds" message below. The yesterday read is the slimmed board projection
  // (first book + the first h2h/spreads/totals), which is all this page reads.
  const game =
    odds.find((g) => g.id === params.gameId) ??
    (await getYesterdayOddsForSport(sportMeta.key)).find((g) => g.id === params.gameId);

  if (!game) {
    return (
      <div className="mx-auto max-w-2xl">
        <Link href={backToLiveHref(sportMeta.key, searchParams.view)} className="text-sm text-brand-600">
          &larr; Back to Live
        </Link>
        <div className="mt-4 rounded-card bg-card p-10 text-center shadow-soft">
          <p className="text-sm text-muted-foreground">
            This game isn&apos;t in today&apos;s odds anymore - odds refresh daily, so a game from an
            earlier day won&apos;t show up here.
          </p>
        </div>
      </div>
    );
  }

  const scores = await getLiveScoresForSport(sportMeta.key);
  const score = matchScoreToGame(scores, game, sportMeta.key);
  const isLive = score?.status === "live";
  const isFinal = score?.status === "final";
  const unplayed = unplayedLabel(score?.status);

  // MLB and NFL get the head-to-head header and the richer picks list below;
  // every other sport keeps the plain two-row header and picks table.
  const isMlb = sportMeta.key === "baseball_mlb";
  const isNfl = sportMeta.key === "americanfootball_nfl";

  // Head-to-head header data (MLB/NFL only - see the render below). Team
  // records reuse getTeamRecordAsOf exactly as it already exists elsewhere
  // (team-record.ts) - its day-before-this-game cutoff already means "this
  // team's record entering this game", which is exactly what a header needs,
  // so no new record reader was written for this. The live situation line
  // reuses the cached live-state fetchers (getMlbLiveGameState /
  // getNflLiveGameState) for the header's SSR render.
  let awayRecordText: string | null = null;
  let homeRecordText: string | null = null;
  let situationText: string | null = null;

  if (isMlb || isNfl) {
    const gameDate = new Date(game.commenceTime);
    const [awayRecordAsOf, homeRecordAsOf] = await Promise.all([
      getTeamRecordAsOf(sportMeta.key, game.awayTeam, gameDate),
      getTeamRecordAsOf(sportMeta.key, game.homeTeam, gameDate),
    ]);
    awayRecordText = formatRecordText(awayRecordAsOf.record);
    homeRecordText = formatRecordText(homeRecordAsOf.record);

    if (isLive) {
      const liveId = score?.id ?? game.id;
      if (isMlb) {
        const state = await getMlbLiveGameState(liveId);
        const latest = state.plays[state.plays.length - 1];
        if (latest && score?.inningHalf && score?.inningOrdinal) {
          situationText = `${score.inningHalf} ${score.inningOrdinal} · ${latest.outs} out${latest.outs === 1 ? "" : "s"}`;
        }
      } else {
        const state = await getNflLiveGameState(liveId);
        if (state.situation?.down && state.situation.distance !== null) {
          situationText = `${ordinalSuffix(state.situation.down)} & ${state.situation.distance}`;
        }
      }
    }
  }

  // The Heavy Consensus hit rate: the viewer's own, cached per viewer (see live/page.tsx).
  const [matchedPicks, heavyRate] = await Promise.all([
    getPicksForGame(user.id, {
      sportName: sportMeta.label,
      homeTeam: game.homeTeam,
      awayTeam: game.awayTeam,
      commenceTime: new Date(game.commenceTime),
    }),
    isMlb || isNfl ? getHeavyConsensusRate(user.id) : Promise.resolve(null),
  ]);

  // MLB/NFL only - the richer picks-list component from the /live tab
  // (GamePicksExpander), reused directly rather than rebuilt. Mapping logic
  // here mirrors live/page.tsx's own expanderPicksByGame construction
  // exactly (classifyPickTeamGroup/shortTeamName/pickCategory/getTeamColor -
  // all pure, reused as-is), just applied to this one game's already-fetched
  // matchedPicks instead of a whole slate.
  const gameLabel = matchupText(sportMeta.label, shortTeamName(game.awayTeam, sportMeta.label), shortTeamName(game.homeTeam, sportMeta.label));
  const expanderPicks: ExpanderPick[] =
    isMlb || isNfl
      ? matchedPicks.map((p) => {
          const teamGroup = classifyPickTeamGroup(p, game, sportMeta.label);
          return {
            pickId: p.id,
            capperId: p.capperId,
            capperName: p.capper.name,
            capperColorTag: p.capper.colorTag,
            capperIsFavorite: p.capper.isFavorite,
            category: pickCategory({ ...p, sportName: sportMeta.label }),
            leagueName: sportMeta.label,
            gameId: game.id,
            gameLabel,
            betDetail: formatPickLabel(p.betDetail, p.betType, p.line) ?? betTypeLabel(p.betType),
            odds: p.odds,
            units: p.units,
            status: p.status,
            betType: p.betType,
            period: p.period,
            rawBetDetail: p.betDetail,
            line: p.line,
            homeTeam: game.homeTeam,
            awayTeam: game.awayTeam,
            gameTime: game.commenceTime,
            // Heavy Consensus counts only picks posted before the start.
            datePosted: p.datePosted.toISOString(),
            ev: evBadgeData(p),
            teamGroup,
            teamLabel:
              teamGroup === "AWAY"
                ? shortTeamName(game.awayTeam, sportMeta.label)
                : teamGroup === "HOME"
                  ? shortTeamName(game.homeTeam, sportMeta.label)
                  : "",
            teamColor:
              teamGroup === "AWAY"
                ? getTeamColor(sportMeta.key, game.awayTeam)
                : teamGroup === "HOME"
                  ? getTeamColor(sportMeta.key, game.homeTeam)
                  : null,
          };
        })
      : [];

  const book = game.bookmakers[0];
  const findMarketAcrossBooks = (key: string) => {
    for (const b of game.bookmakers) {
      const m = findMarket(b, key);
      if (m) return m;
    }
    return undefined;
  };
  const h2h = findMarketAcrossBooks("h2h");
  const spreads = findMarketAcrossBooks("spreads");
  const totals = findMarketAcrossBooks("totals");
  const homeH2h = h2h?.outcomes.find((o: any) => o.name === game.homeTeam);
  const awayH2h = h2h?.outcomes.find((o: any) => o.name === game.awayTeam);
  const homeSpread = spreads?.outcomes.find((o: any) => o.name === game.homeTeam);
  const awaySpread = spreads?.outcomes.find((o: any) => o.name === game.awayTeam);
  const over = totals?.outcomes.find((o: any) => o.name === "Over");
  const overText = over ? `O/U ${over.point} (${formatOdds(over.price)})` : null;
  const isPregame = !isLive && !isFinal;

  const logos = scoreLogos(score, sportMeta.key, game);
  const awaySide: HeadToHeadSide = {
    logoUrl: logos.away,
    fullName: game.awayTeam,
    shortName: shortTeamName(game.awayTeam, sportMeta.label),
    sportKey: sportMeta.key,
    recordText: awayRecordText,
    oddsText: awayH2h ? "ML " + formatOdds(awayH2h.price) + (awaySpread ? " · " + (awaySpread.point! > 0 ? "+" : "") + awaySpread.point : "") : null,
    score: teamScore(score, game.awayTeam, sportMeta.key),
  };
  const homeSide: HeadToHeadSide = {
    logoUrl: logos.home,
    fullName: game.homeTeam,
    shortName: shortTeamName(game.homeTeam, sportMeta.label),
    sportKey: sportMeta.key,
    recordText: homeRecordText,
    oddsText: homeH2h ? "ML " + formatOdds(homeH2h.price) + (homeSpread ? " · " + (homeSpread.point! > 0 ? "+" : "") + homeSpread.point : "") : null,
    score: teamScore(score, game.homeTeam, sportMeta.key),
  };

  // A game can go final without the user ever visiting /picks. Grading is not
  // part of this render: once this game is final and the viewer still has a
  // pending pick on it, GradeDuePicks grades after paint (this game's sport
  // only) and refreshes if a status changed - see lib/gradeable-picks.ts.
  const gradeable = gradeablePicks(
    matchedPicks.map((p) => ({
      id: p.id,
      sportKey: RESOLVABLE_SPORT_KEYS.includes(sportMeta.key) ? sportMeta.key : null,
      status: p.status,
      hasFinalResult: false,
      feedStatus: isFinal ? "final" : isLive ? "live" : null,
    }))
  );

  return (
    <div className="mx-auto max-w-2xl">
      {gradeable.sportKeys.length > 0 && <GradeDuePicks sportKeys={gradeable.sportKeys} dueKey={gradeable.dueKey} />}
      <Link href={backToLiveHref(sportMeta.key, searchParams.view)} className="text-sm text-brand-600">
        &larr; Back to Live
      </Link>

      <div className="mt-3 rounded-card bg-card p-5 shadow-soft">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-xs text-muted-foreground">
            <LocalGameTime
              date={game.commenceTime}
              options={{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }}
            />
            {book && " - " + book.title}
          </div>
          {isLive && (
            <span className="flex items-center gap-1.5">
              {/* MLB's inning/half badge moves into the head-to-head header's
                  own center block below (situationText) - suppressed here
                  only for MLB so it isn't shown twice. Harmless no-op for
                  every other sport: inningHalf/inningOrdinal only ever
                  populate for MLB (see odds.ts's ScoreGame comment). */}
              {!isMlb && score?.inningHalf && score?.inningOrdinal && (
                <span className="text-xs text-muted-foreground">
                  {score.inningHalf} {score.inningOrdinal}
                </span>
              )}
              <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-500/15 dark:text-red-400">LIVE</span>
            </span>
          )}
          {isFinal && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">FINAL</span>
          )}
          {unplayed && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{unplayed.toUpperCase()}</span>
          )}
        </div>

        {isMlb || isNfl ? (
          <GameHeadToHeadHeader away={awaySide} home={homeSide} situationText={situationText} overText={overText} isPregame={isPregame} />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div className="flex items-center justify-between">
                <span className="flex min-w-0 items-center gap-2">
                  <TeamMark logoUrl={logos.away} fallback={null} />
                  <TeamLink sportKey={sportMeta.key} name={game.awayTeam} className="truncate text-sm font-medium" />
                </span>
                <span className="text-xs text-muted-foreground">
                  {teamScore(score, game.awayTeam, sportMeta.key) ?? ""}
                </span>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                {awayH2h && "ML " + formatOdds(awayH2h.price)}
                {awaySpread && " - " + (awaySpread.point! > 0 ? "+" : "") + awaySpread.point}
              </div>

              <div className="flex items-center justify-between">
                <span className="flex min-w-0 items-center gap-2">
                  <TeamMark logoUrl={logos.home} fallback={null} />
                  <TeamLink sportKey={sportMeta.key} name={game.homeTeam} className="truncate text-sm font-medium" />
                </span>
                <span className="text-xs text-muted-foreground">
                  {teamScore(score, game.homeTeam, sportMeta.key) ?? ""}
                </span>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                {homeH2h && "ML " + formatOdds(homeH2h.price)}
                {homeSpread && " - " + (homeSpread.point! > 0 ? "+" : "") + homeSpread.point}
              </div>
            </div>

            {over && (
              <div className="mt-2 text-xs text-muted-foreground">
                Total: O/U {over.point} ({formatOdds(over.price)})
              </div>
            )}
          </>
        )}
      </div>

      {isMlb || isNfl ? (
        // Same card shell (rounded-card bg-card shadow-soft p-4) the /live
        // tab already wraps this component in (live-scoreboard.tsx) - the
        // component itself supplies its own internal spacing (mt-3 on its
        // toggle button), so this wrapper only needs to match that card
        // treatment, not add any layout of its own. GamePicksExpander
        // itself renders null for zero picks (same as on /live), so an empty
        // game gets the same "no picks" card the other sports show instead
        // of a bare header.
        expanderPicks.length > 0 ? (
          <div className="mt-4 rounded-card bg-card p-4 shadow-soft">
            <GamePicksExpander picks={expanderPicks} heavyRate={heavyRate} teamLogos={logos} />
          </div>
        ) : (
          <div className="mt-4 rounded-card bg-card shadow-soft">
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">No logged picks for this game.</p>
          </div>
        )
      ) : (
        <div className="mt-4 rounded-card bg-card shadow-soft">
          <div className="border-b border-border-subtle px-5 py-3 text-sm font-medium text-muted-foreground">
            Your picks on this game
          </div>
          {matchedPicks.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-muted-foreground">No logged picks for this game.</p>
          ) : (
            <div className="divide-y divide-border-subtle">
              {matchedPicks.map((pick) => (
                <div key={pick.id} className="flex items-center justify-between px-5 py-3">
                  {/* A badge row's text takes the free width (EvPickLine sizes to it); a badge-less row is unchanged. */}
                  <div className={evBadgeData(pick) ? "min-w-0 flex-1" : undefined}>
                    <div className="text-sm font-medium">{pick.capper.name}</div>
                    {evBadgeData(pick) ? (
                      // With the +EV badge: exactly the badge-less row's height (see EvPickLine).
                      <EvPickLine
                        className="mt-0.5 text-xs text-muted-foreground"
                        label={formatPickLabel(pick.betDetail, pick.betType, pick.line) ?? betTypeLabel(pick.betType)}
                        tail={"- " + (pick.odds > 0 ? "+" : "") + pick.odds + " - " + pick.units + "u"}
                        ev={evBadgeData(pick)!}
                      />
                    ) : (
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {formatPickLabel(pick.betDetail, pick.betType, pick.line) ?? betTypeLabel(pick.betType)} -{" "}
                        {pick.odds > 0 ? "+" : ""}
                        {pick.odds} - {pick.units}u
                      </div>
                    )}
                  </div>
                  <PickStatusButtons pickId={pick.id} status={pick.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
