// Test fixture: a catalog parse followed by the roster pass, for tests that read a player prop written with its
// league code first ("NFL Josh Allen 250+ passing yards"). parseCatalog parks such a line (no team on it) for the
// roster pass with its code (unresolvedCodes); the roster pass places it on the player's team. Here every coded
// line's typed player is on a fixture roster of that league, so the pick comes out exactly as an import builds it:
// same sport, bet type and description. Pure - no network, no database.
import { isMlbPitcherMarket } from "@/lib/mlb-prop";
import { parseCatalog, parseSupportedMlbProp, withoutLeadingLeagueCode, type ParsedPick } from "@/lib/parse-catalog";
import { parsePlayerProp } from "@/lib/bet-line";
import { parseNhlPlayerProp } from "@/lib/nhl-prop";
import { recoverUnresolvedLines } from "@/lib/recover-unresolved-lines";
import type { RosterPlayer } from "@/server/data/nfl-roster";

export const CODED_PROP_TEAM = { NFL: "Buffalo Bills", NHL: "Toronto Maple Leafs", MLB: "Atlanta Braves" } as const;

function rosterPlayer(name: string, team: string, position: string, id: number): RosterPlayer {
  const words = name.split(/\s+/);
  return { playerName: name, firstName: words.slice(0, -1).join(" "), lastName: words[words.length - 1], team, position, externalPlayerId: "fixture-" + id };
}

/** The picks an import gets from `text`: the parser's own, then the coded lines the roster pass placed. */
export function parseWithCodedRosterPass(text: string, knownCapperNames: string[] = []): ParsedPick[] {
  const parsed = parseCatalog(text, knownCapperNames);
  const nfl: RosterPlayer[] = [];
  const nhl: RosterPlayer[] = [];
  const mlb: RosterPlayer[] = [];
  parsed.unresolved.forEach((line, i) => {
    const code = parsed.unresolvedCodes[i];
    const body = withoutLeadingLeagueCode(line);
    if (code === "NFL") {
      const name = parsePlayerProp(body)?.playerName;
      if (name) nfl.push(rosterPlayer(name, CODED_PROP_TEAM.NFL, "QB", i));
    } else if (code === "NHL") {
      const name = parseNhlPlayerProp(body)?.playerName;
      if (name) nhl.push(rosterPlayer(name, CODED_PROP_TEAM.NHL, "C", i));
    } else if (code === "MLB") {
      const prop = parseSupportedMlbProp(body);
      if (prop) mlb.push(rosterPlayer(prop.playerName, CODED_PROP_TEAM.MLB, isMlbPitcherMarket(prop.propMarket) ? "P" : "RF", i));
    }
  });
  // Only the coded lines: any other unresolved line keeps whatever its own test says about it.
  const coded = parsed.unresolved.map((_, i) => i).filter((i) => parsed.unresolvedCodes[i] !== undefined);
  const rec = recoverUnresolvedLines(
    coded.map((i) => parsed.unresolved[i]),
    coded.map((i) => parsed.unresolvedCapperNames[i]),
    [],
    nfl,
    parsed.picks,
    nhl,
    mlb,
    [],
    [],
    {},
    undefined,
    Object.fromEntries(coded.map((i, j) => [j, parsed.unresolvedCodes[i]]))
  );
  return [...parsed.picks, ...rec.recovered];
}
