// Parlay Generator leg tile logos ("Option A"): which mark(s) a leg shows and what each falls back to
// (lib/parlay/leg-logos.ts), and the LegLogo component on jsdom (components/parlay/leg-logo.tsx). Pinned:
//   - moneyline / spread -> the backed team's logo (away or home), ESPN resizer first, full 500px logo second;
//   - a total -> two marks, away then home;
//   - a player prop (OTHER) -> one league circle, no logo, navy;
//   - college -> fallback only (no logo URL), abbreviation from the name, team colour when the table has one;
//   - an unknown pro team -> fallback with a derived abbreviation, navy;
//   - the component: the rank badge, a plain <img> (width / height, lazy, alt=""), a failed URL moves to the
//     next and the last failure shows the abbreviation circle - never a broken image; no request is made.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/parlay/leg-logo-acceptance-test.ts
import { JSDOM } from "jsdom";
import { deriveAbbreviation, FALLBACK_NAVY, legLogos, smallLogoUrl, type LegLogoPick } from "@/lib/parlay/leg-logos";

let failures = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}: ${label}${!pass && detail ? "  " + detail : ""}`);
  if (!pass) failures++;
}

const KC_FULL = "https://a.espncdn.com/i/teamlogos/nfl/500/kc.png";
const KC_SMALL = "https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/kc.png&w=100&h=100";
const NE_FULL = "https://a.espncdn.com/i/teamlogos/nfl/500/ne.png";
const nfl = (teamGroup: LegLogoPick["teamGroup"]): LegLogoPick => ({ leagueName: "NFL", teamGroup, awayTeam: "New England Patriots", homeTeam: "Kansas City Chiefs" });

// ---- Selection ------------------------------------------------------------------------------------
check("smallLogoUrl: ESPN resizer at 100px", smallLogoUrl(KC_FULL) === KC_SMALL, smallLogoUrl(KC_FULL));
check("smallLogoUrl: a non-ESPN URL passes through", smallLogoUrl("https://example.com/x.png") === "https://example.com/x.png");

{
  const l = legLogos(nfl("HOME"));
  check("spread / ML on the home team: one mark, that team", l.kind === "ONE" && l.mark.team === "Kansas City Chiefs");
  if (l.kind === "ONE") {
    check("  logos: resizer then full", l.mark.logos.length === 2 && l.mark.logos[0] === KC_SMALL && l.mark.logos[1] === KC_FULL, JSON.stringify(l.mark.logos));
    check("  fallback: ESPN abbreviation KC", l.mark.abbr === "KC", l.mark.abbr);
    check("  fallback colour: the team's colour", l.mark.color !== FALLBACK_NAVY && /^#[0-9A-F]{6}$/i.test(l.mark.color), l.mark.color);
    check("  not college", l.mark.collegeSportKey === null);
  }
}
{
  const l = legLogos(nfl("AWAY"));
  check("ML on the away team: that team's logo", l.kind === "ONE" && l.mark.team === "New England Patriots" && l.mark.logos[1] === NE_FULL && l.mark.abbr === "NE");
}
{
  const l = legLogos(nfl("TOTALS"));
  check("game total: two marks, away then home", l.kind === "TWO" && l.away.team === "New England Patriots" && l.home.team === "Kansas City Chiefs");
  if (l.kind === "TWO") check("  both have logos", l.away.logos.length === 2 && l.home.logos.length === 2);
}
{
  const l = legLogos({ leagueName: "NBA", teamGroup: "OTHER", awayTeam: "Boston Celtics", homeTeam: "Los Angeles Lakers" });
  check("player prop: one league circle, no logo, navy", l.kind === "ONE" && l.mark.logos.length === 0 && l.mark.abbr === "NBA" && l.mark.color === FALLBACK_NAVY && l.mark.team === "");
}
{
  const l = legLogos({ leagueName: "NHL", teamGroup: "HOME", awayTeam: "Boston Bruins", homeTeam: "Springfield Isotopes" });
  check(
    "unknown pro team: fallback, derived abbreviation, navy",
    l.kind === "ONE" && l.mark.logos.length === 0 && l.mark.abbr === "SPRI" && l.mark.color === FALLBACK_NAVY,
    l.kind === "ONE" ? JSON.stringify(l.mark) : ""
  );
}
{
  const l = legLogos({ leagueName: "NCAAF", teamGroup: "AWAY", awayTeam: "Stanford Cardinal", homeTeam: "Oregon State Beavers" });
  check("college: fallback only, no logo URL", l.kind === "ONE" && l.mark.logos.length === 0);
  if (l.kind === "ONE") {
    check("  college: abbreviation from the name (STAN)", l.mark.abbr === "STAN", l.mark.abbr);
    check("  college: may take ESPN's abbreviation from the loaded team list", l.mark.collegeSportKey === "americanfootball_ncaaf");
  }
  const t = legLogos({ leagueName: "NCAAB", teamGroup: "TOTALS", awayTeam: "Western Michigan Broncos", homeTeam: "Texas State Bobcats" });
  check("college total: two fallback marks", t.kind === "TWO" && t.away.logos.length === 0 && t.home.logos.length === 0 && t.away.abbr === "WM" && t.home.abbr === "TS");
}
check("deriveAbbreviation: fighter initials", deriveAbbreviation("Charles Oliveira", false) === "CO");
check("deriveAbbreviation: accents folded", deriveAbbreviation("San José State Spartans") === "SJS");
check("deriveAbbreviation: one word", deriveAbbreviation("Army") === "ARMY");
check("deriveAbbreviation: empty", deriveAbbreviation("  ") === "?");

// ---- The component on jsdom ---------------------------------------------------------------------------
async function main() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/parlay" });
  const win = dom.window as unknown as Window & typeof globalThis;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = win.document;
  g.HTMLElement = win.HTMLElement;
  g.Event = win.Event;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const requests: string[] = [];
  g.fetch = async (url: string) => {
    requests.push(String(url));
    return new Response(JSON.stringify({ teams: [] }), { status: 200 });
  };

  const React = await import("react");
  g.React = React;
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const { LegLogo } = await import("./leg-logo");
  const h = React.createElement;

  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host);
  const render = async (n: number, pick: LegLogoPick) => {
    await act(async () => root.render(h(LegLogo, { n, pick })));
  };
  const imgs = () => Array.from(host.querySelectorAll("img"));
  const fail = async (img: HTMLImageElement) => {
    await act(async () => {
      img.dispatchEvent(new win.Event("error"));
    });
  };

  // jsdom never loads images; mark them as not yet complete so the mount check leaves them be (a real browser
  // reports a lazy image that hasn't loaded as not complete).
  Object.defineProperty(win.HTMLImageElement.prototype, "complete", { get: () => false, configurable: true });

  await render(1, nfl("HOME"));
  const badge = host.querySelector("[data-leg-rank]");
  check("component: rank badge shows the leg's number", badge?.textContent === "1");
  let img = imgs()[0];
  check("component: one plain <img> on the ESPN resizer", imgs().length === 1 && img.getAttribute("src") === KC_SMALL, img?.getAttribute("src") ?? "none");
  check(
    "component: explicit width / height, lazy, decorative",
    img.getAttribute("width") === "52" && img.getAttribute("height") === "52" && img.getAttribute("loading") === "lazy" && img.getAttribute("alt") === "" && img.getAttribute("aria-hidden") === "true"
  );
  await fail(img);
  img = imgs()[0];
  check("component: a failed resizer URL moves to the full logo", img?.getAttribute("src") === KC_FULL, img?.getAttribute("src") ?? "none");
  await fail(img);
  const fb = host.querySelector("[data-leg-logo='fallback']") as HTMLElement | null;
  check("component: after the last failure, the abbreviation circle - no image left", imgs().length === 0 && fb?.textContent === "KC");
  check("component: the circle has the team's colour", Boolean(fb?.style.backgroundColor));

  await render(2, nfl("TOTALS"));
  check("component: a total shows two logos", host.querySelector("[data-leg-logos='TWO']") !== null && imgs().length === 2, String(imgs().length));
  check("component: a total's images are 32px", imgs().every((i) => i.getAttribute("width") === "32"));
  check("component: a total keeps the rank badge", host.querySelector("[data-leg-rank]")?.textContent === "2");

  await render(3, { leagueName: "NBA", teamGroup: "OTHER", awayTeam: "Boston Celtics", homeTeam: "Los Angeles Lakers" });
  check("component: a prop shows the league circle, no image", imgs().length === 0 && host.querySelector("[data-leg-logo='fallback']")?.textContent === "NBA");

  check("component: pro / prop marks make no request", requests.length === 0, requests.join(", "));

  await render(4, { leagueName: "NCAAF", teamGroup: "AWAY", awayTeam: "Stanford Cardinal", homeTeam: "Oregon State Beavers" });
  check("component: college shows the fallback, no image", imgs().length === 0 && host.querySelector("[data-leg-logo='fallback']")?.textContent === "STAN");
  check(
    "component: college reads the shared team list (the one TeamLink loads), nothing else",
    requests.length <= 1 && requests.every((r) => r.startsWith("/api/teams/index?league=americanfootball_ncaaf")),
    requests.join(", ")
  );

  await act(async () => root.unmount());
  if (failures > 0) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nAll leg-logo checks passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
