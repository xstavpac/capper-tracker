// What the team profile modal shows, worked out from one team_profile_snapshots row. Pure (no DB, no React),
// so the numbers and the insight sentences are tested without a render.
//
// Rules:
//   - A rate is W / (W + L): pushes (and NFL ties) are left out. A bucket with fewer than MIN_DECIDED decided
//     games shows its record with "—" for the rate (pct = null).
//   - Moneyline / win rate: wins vs losses + NHL OT losses.
//   - The spread is named by league: Puck Line (NHL), Run Line (MLB), ATS (the rest).
//   - Bar tone: green at 55%+, blue 45-55%, red under 45%.

import type { StatFormat, TeamStat } from "@/lib/team-profile-stats";

export const MIN_DECIDED = 5;

// The row fields the modal reads (getTeamProfile's TeamProfile carries all of them).
export type TeamProfileData = {
  sportKey: string;
  slug: string;
  displayName: string;
  abbreviation: string;
  logoUrl: string | null;
  seasonLabel: string;
  wins: number;
  losses: number;
  otLosses: number | null;
  ties: number | null;
  homeRecord: string;
  awayRecord: string;
  last10Record: string;
  last10Results: string | null;
  streak: string | null;
  atsW: number; atsL: number; atsP: number;
  atsHomeW: number; atsHomeL: number; atsHomeP: number;
  atsAwayW: number; atsAwayL: number; atsAwayP: number;
  atsLast10W: number; atsLast10L: number; atsLast10P: number;
  ouO: number; ouU: number; ouP: number;
  ouHomeO: number; ouHomeU: number; ouHomeP: number;
  ouAwayO: number; ouAwayU: number; ouAwayP: number;
  ouLast10O: number; ouLast10U: number; ouLast10P: number;
  mlFavW: number; mlFavL: number; mlDogW: number; mlDogL: number;
  stats: TeamStat[];
};

const LEAGUE_LABEL: Record<string, string> = {
  icehockey_nhl: "NHL",
  basketball_nba: "NBA",
  americanfootball_nfl: "NFL",
  baseball_mlb: "MLB",
  basketball_wnba: "WNBA",
  americanfootball_ncaaf: "NCAAF",
  basketball_ncaab: "NCAAB",
};
export const leagueLabel = (sportKey: string) => LEAGUE_LABEL[sportKey] ?? sportKey.toUpperCase();

// "Puck Line" / "Run Line" / "ATS", and the short form used in the Home / Away cards ("PL" / "RL" / "ATS").
export function spreadName(sportKey: string): { long: string; short: string } {
  if (sportKey === "icehockey_nhl") return { long: "Puck Line", short: "PL" };
  if (sportKey === "baseball_mlb") return { long: "Run Line", short: "RL" };
  return { long: "ATS", short: "ATS" };
}

// W / (W + L) as a whole percent, or null under MIN_DECIDED decided games.
export function rate(w: number, l: number): number | null {
  const n = w + l;
  return n < MIN_DECIDED ? null : Math.round((w / n) * 100);
}
export const pctText = (p: number | null) => (p === null ? "—" : p + "%");

// Green or red only, split at 50% - the same rule as the app's record color (getRecordColor in server/data/stats.ts,
// which this client-side module can't import).
export type Tone = "green" | "red";
export const toneOf = (p: number): Tone => (p >= 50 ? "green" : "red");

const DASH = "–"; // en dash, as records are printed
// Numbers joined with en dashes; a trailing push / tie / OTL part only when `keepLast` or non-zero.
export const joinRecord = (parts: number[]) => parts.join(DASH);
// A stored "9-1-2" record string -> its numbers ([] when it isn't one).
export function parseRecordString(s: string | null | undefined): number[] {
  if (!s || !/^\d+(-\d+)*$/.test(s.trim())) return [];
  return s.trim().split("-").map(Number);
}
const printRecord = (s: string) => {
  const n = parseRecordString(s);
  return n.length ? joinRecord(n) : s;
};

// The header record: W–L, W–L–OTL in the NHL, plus ties when the row has them (non-null).
export function overallRecord(p: TeamProfileData): string {
  const parts = [p.wins, p.losses];
  if (p.otLosses !== null) parts.push(p.otLosses);
  if (p.ties !== null) parts.push(p.ties);
  return joinRecord(parts);
}

// A home / away / last-10 record string's win rate: wins vs every non-tie loss (NHL: L + OTL).
// NFL strings are W-L-T: the third number is a tie, left out. NHL strings are W-L-OTL: counted as losses.
function recordRate(sportKey: string, s: string): number | null {
  const n = parseRecordString(s);
  if (n.length < 2) return null;
  const losses = n[1] + (sportKey === "icehockey_nhl" ? (n[2] ?? 0) : 0);
  return rate(n[0], losses);
}

export type BetRow = { key: string; label: string; record: string; pct: number | null };
export type SplitCard = { record: string; winPct: number | null; coverPct: number | null; overPct: number | null };

export type TeamProfileView = {
  league: string;
  subtitle: string; // "NHL · 2026-27 Regular Season"
  record: string;
  winPct: number | null;
  spreadLong: string;
  spreadShort: string;
  coverPct: number | null;
  coverRecord: string;
  overPct: number | null;
  overRecord: string;
  home: SplitCard;
  away: SplitCard;
  betting: BetRow[];
  stats: { key: string; label: string; value: string }[];
  recent: { last10: string; last10Spread: string; last10Totals: string; streak: string | null; results: ("W" | "L" | "O" | "T")[] };
  insights: Insight[];
};

// An insight sentence and its sentiment: good for the team (up), bad (down), or just a lean (neutral, e.g. Over/Under).
export type Insight = { text: string; tone: "up" | "down" | "neutral" };

export function formatStat(value: number, format: StatFormat): string {
  switch (format) {
    case "dec1":
      return value.toFixed(1);
    case "dec2":
      return value.toFixed(2);
    case "pct":
      return value.toFixed(1) + "%";
    case "avg":
      return value.toFixed(3).replace(/^0(?=\.)/, "");
    case "signed":
      return (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(Math.round(value));
    default:
      return String(value);
  }
}

const wlp = (w: number, l: number, p: number) => joinRecord(p > 0 ? [w, l, p] : [w, l]);

export function buildTeamProfileView(p: TeamProfileData): TeamProfileView {
  const league = leagueLabel(p.sportKey);
  const { long, short } = spreadName(p.sportKey);
  const mlLosses = p.losses + (p.otLosses ?? 0);
  const winPct = rate(p.wins, mlLosses);
  const coverPct = rate(p.atsW, p.atsL);
  const overPct = rate(p.ouO, p.ouU);

  const split = (rec: string, aw: number, al: number, oo: number, ou: number): SplitCard => ({
    record: printRecord(rec),
    winPct: recordRate(p.sportKey, rec),
    coverPct: rate(aw, al),
    overPct: rate(oo, ou),
  });

  const betting: BetRow[] = [
    { key: "ml", label: "Moneyline", record: joinRecord([p.wins, mlLosses]), pct: winPct },
    { key: "spread", label: long, record: wlp(p.atsW, p.atsL, p.atsP), pct: coverPct },
    { key: "over", label: "Game Over", record: joinRecord([p.ouO, p.ouU]), pct: overPct },
    { key: "under", label: "Game Under", record: joinRecord([p.ouU, p.ouO]), pct: rate(p.ouU, p.ouO) },
  ];
  if (p.mlFavW + p.mlFavL > 0) betting.push({ key: "fav", label: "Favorite ML", record: joinRecord([p.mlFavW, p.mlFavL]), pct: rate(p.mlFavW, p.mlFavL) });
  if (p.mlDogW + p.mlDogL > 0) betting.push({ key: "dog", label: "Underdog ML", record: joinRecord([p.mlDogW, p.mlDogL]), pct: rate(p.mlDogW, p.mlDogL) });

  const results = (p.last10Results ?? "").split("").filter((c): c is "W" | "L" | "O" | "T" => c === "W" || c === "L" || c === "O" || c === "T");
  const totalsParts = [`${p.ouLast10O} Over`, `${p.ouLast10U} Under`];
  if (p.ouLast10P > 0) totalsParts.push(`${p.ouLast10P} Push`);

  const view: TeamProfileView = {
    league,
    subtitle: `${league} · ${p.seasonLabel}`,
    record: overallRecord(p),
    winPct,
    spreadLong: long,
    spreadShort: short,
    coverPct,
    coverRecord: wlp(p.atsW, p.atsL, p.atsP),
    overPct,
    overRecord: wlp(p.ouO, p.ouU, p.ouP),
    home: split(p.homeRecord, p.atsHomeW, p.atsHomeL, p.ouHomeO, p.ouHomeU),
    away: split(p.awayRecord, p.atsAwayW, p.atsAwayL, p.ouAwayO, p.ouAwayU),
    betting,
    stats: (p.stats ?? []).map((s) => ({ key: s.key, label: s.label, value: formatStat(s.value, s.format) })),
    recent: {
      last10: printRecord(p.last10Record),
      last10Spread: wlp(p.atsLast10W, p.atsLast10L, p.atsLast10P),
      last10Totals: totalsParts.join(" • "),
      streak: p.streak,
      results,
    },
    insights: [],
  };
  view.insights = buildInsights(p, view);
  return view;
}

// 2-3 plain sentences from the row. Each rule only speaks with MIN_DECIDED+ decided games behind it.
// Order: the home/away split (or the overall win rate), the cover rate, the over/under lean, then a streak.
export function buildInsights(p: TeamProfileData, v: TeamProfileView): Insight[] {
  const out: Insight[] = [];
  const up = (text: string): Insight => ({ text, tone: "up" });
  const down = (text: string): Insight => ({ text, tone: "down" });
  const neutral = (text: string): Insight => ({ text, tone: "neutral" });
  const { home, away } = v;
  if (home.winPct !== null && away.winPct !== null && Math.abs(home.winPct - away.winPct) >= 15) {
    out.push(
      home.winPct > away.winPct
        ? up(`Strong at home with a ${home.winPct}% win rate (${home.record}).`)
        : up(`Better on the road with a ${away.winPct}% win rate (${away.record}).`)
    );
  } else if (v.winPct !== null && (v.winPct >= 60 || v.winPct <= 40)) {
    out.push(v.winPct >= 60 ? up(`Winning ${v.winPct}% of games this season (${v.record}).`) : down(`Struggling straight up: ${v.winPct}% of games won (${v.record}).`));
  }

  if (v.coverPct !== null) {
    const line = v.spreadLong === "ATS" ? "the spread" : `the ${v.spreadLong.toLowerCase()}`;
    out.push(
      v.coverPct >= 55
        ? up(`Covers ${line} in ${v.coverPct}% of games (${v.coverRecord}).`)
        : v.coverPct < 45
          ? down(`Covers ${line} in only ${v.coverPct}% of games (${v.coverRecord}).`)
          : neutral(`About even against ${line}: ${v.coverPct}% covered (${v.coverRecord}).`)
    );
  }

  // An Over or Under lean is neither good nor bad for the team.
  if (v.overPct !== null) {
    out.push(
      neutral(
        v.overPct >= 55
          ? `Trending Over with a ${v.overPct}% over rate (${v.overRecord} O/U).`
          : v.overPct <= 45
            ? `Leans Under: ${100 - v.overPct}% of decided totals went under (${v.overRecord} O/U).`
            : `Totals split close to even: ${v.overPct}% overs (${v.overRecord} O/U).`
      )
    );
  }

  const m = /^([WL])(\d+)$/.exec(p.streak ?? "");
  if (out.length < 3 && m && Number(m[2]) >= 4) out.push(m[1] === "W" ? up(`On a ${m[2]}-game win streak.`) : down(`Has lost ${m[2]} straight.`));
  return out.slice(0, 3);
}
