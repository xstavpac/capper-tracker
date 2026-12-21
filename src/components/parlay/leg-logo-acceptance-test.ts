// Parlay Generator leg tile logos ("Option A"): which mark(s) a leg shows and what each falls back to
// (lib/parlay/leg-logos.ts), and the LegLogo component on jsdom (components/parlay/leg-logo.tsx). Pinned:
//   - moneyline / spread -> the backed team's logo (away or home), ESPN resizer first, full 500px logo second;
//   - a total -> two marks, away then home;
//   - a player prop (OTHER) -> one league circle, no logo, navy;
//   - college -> no built-in logo; the stored ESPN logo comes from the shared college team list (collegeLogoUrls)
//     only for an exact same-league full-name / alias match - a mascot-only, ambiguous, unknown or other-league
//     name, or a stored URL that isn't ESPN's, keeps the abbreviation circle;
//   - an unknown pro team -> fallback with a derived abbreviation, navy;
//   - the component: the rank badge, a plain <img> (width / height, lazy, alt=""), a failed URL moves to the
//     next and the last failure shows the abbreviation circle - never a broken image; no request is made.
// Pure - no DB. Run with:
//   node --require ./scripts/server-only-stub.cjs --import tsx src/components/parlay/leg-logo-acceptance-test.ts
import { JSDOM } from "jsdom";
import { collegeLogoUrls, deriveAbbreviation, FALLBACK_NAVY, legLogos, smallLogoUrl, teamMark, type LegLogoPick } from "@/lib/parlay/leg-logos";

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
  check("college: no built-in logo URL (it comes from the shared list)", l.kind === "ONE" && l.mark.logos.length === 0);
  if (l.kind === "ONE") {
    check("  college: abbreviation from the name (STAN)", l.mark.abbr === "STAN", l.mark.abbr);
    check("  college: may take ESPN's abbreviation from the loaded team list", l.mark.collegeSportKey === "americanfootball_ncaaf");
  }
  const t = legLogos({ leagueName: "NCAAB", teamGroup: "TOTALS", awayTeam: "Western Michigan Broncos", homeTeam: "Texas State Bobcats" });
  check("college total: two fallback marks", t.kind === "TWO" && t.away.logos.length === 0 && t.home.logos.length === 0 && t.away.abbr === "WM" && t.home.abbr === "TS");
}
// ---- College logos from the shared list ----------------------------------------------------------------
const WMU_FULL = "https://a.espncdn.com/i/teamlogos/ncaa/500/2711.png";
const WMU_SMALL = "https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500/2711.png&w=100&h=100";
const SMC_FULL = "https://a.espncdn.com/i/teamlogos/ncaa/500/2608.png";
const wmu = { sportKey: "basketball_ncaab", displayName: "Western Michigan Broncos", aliases: [] as string[], logoUrl: WMU_FULL };
const smc = { sportKey: "basketball_ncaab", displayName: "Saint Mary's Gaels", aliases: ["St Marys College Gaels"], logoUrl: SMC_FULL };
{
  const m = teamMark("NCAAB", "Western Michigan Broncos");
  const urls = collegeLogoUrls(m, wmu);
  check("college logo: exact full-name match -> resizer then full ESPN logo", urls.length === 2 && urls[0] === WMU_SMALL && urls[1] === WMU_FULL, urls.join(" "));
  check("college logo: case / spacing don't matter", collegeLogoUrls(teamMark("NCAAB", "western michigan  BRONCOS"), wmu).length === 2);
  check("college logo: apostrophe dropped still exact", collegeLogoUrls(teamMark("NCAAB", "Saint Marys Gaels"), smc)[1] === SMC_FULL);
  check("college logo: a stored alias is exact", collegeLogoUrls(teamMark("NCAAB", "St Marys College Gaels"), smc)[1] === SMC_FULL);
  check("college logo: mascot-only name (resolved by shortName) -> no logo", collegeLogoUrls(teamMark("NCAAB", "Gaels"), smc).length === 0);
  check("college logo: list not loaded / unmatched -> no logo", collegeLogoUrls(m, null).length === 0);
  check("college logo: team from another league -> no logo", collegeLogoUrls(m, { ...wmu, sportKey: "americanfootball_ncaaf" }).length === 0);
  check("college logo: resolved team with a different name -> no logo", collegeLogoUrls(teamMark("NCAAB", "Boise State Broncos"), wmu).length === 0);
  check("college logo: no stored logo -> no logo", collegeLogoUrls(m, { ...wmu, logoUrl: null }).length === 0);
  check("college logo: a non-ESPN stored URL is rejected", collegeLogoUrls(m, { ...wmu, logoUrl: "https://evil.example/x.png" }).length === 0);
  check("college logo: never for a pro mark", collegeLogoUrls(teamMark("NFL", "Kansas City Chiefs"), { ...wmu, sportKey: "americanfootball_nfl" }).length === 0);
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
  const ncaab = [
    { sportKey: "basketball_ncaab", slug: "western-michigan-broncos", displayName: "Western Michigan Broncos", shortName: "Broncos", abbreviation: "WMU", aliases: [], logoUrl: WMU_FULL },
    { sportKey: "basketball_ncaab", slug: "boise-state-broncos", displayName: "Boise State Broncos", shortName: "Broncos", abbreviation: "BSU", aliases: [], logoUrl: "https://a.espncdn.com/i/teamlogos/ncaa/500/68.png" },
    { sportKey: "basketball_ncaab", slug: "texas-state-bobcats", displayName: "Texas State Bobcats", shortName: "Bobcats", abbreviation: "TXST", aliases: [], logoUrl: null },
    { sportKey: "basketball_ncaab", slug: "saint-marys-gaels", displayName: "Saint Mary's Gaels", shortName: "Gaels", abbreviation: "SMC", aliases: [], logoUrl: SMC_FULL },
  ];
  g.fetch = async (url: string) => {
    requests.push(String(url));
    const teams = String(url).includes("league=basketball_ncaab") ? ncaab : [];
    return new Response(JSON.stringify({ teams }), { status: 200 });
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

  // NCAAB, with a loaded list: logos only for exact names; everything else keeps the circle.
  const settle = async () => {
    for (let k = 0; k < 3; k++) await act(async () => new Promise((r) => setTimeout(r, 0)));
  };
  await render(5, { leagueName: "NCAAB", teamGroup: "TOTALS", awayTeam: "Western Michigan Broncos", homeTeam: "Texas State Bobcats" });
  await settle();
  {
    const marks = Array.from(host.querySelectorAll("[data-leg-logo]")) as HTMLElement[];
    const away = marks.find((m) => m.dataset.team === "Western Michigan Broncos");
    const home = marks.find((m) => m.dataset.team === "Texas State Bobcats");
    check("component: college total - exact name shows its ESPN logo (resizer first)", away?.dataset.legLogo === "logo" && away.querySelector("img")?.getAttribute("src") === WMU_SMALL, away?.outerHTML ?? "none");
    check("component: college with no stored logo -> circle with ESPN's abbreviation", home?.dataset.legLogo === "fallback" && home.textContent === "TXST", home?.outerHTML ?? "none");
    const img = away?.querySelector("img") as HTMLImageElement | null;
    if (img) await fail(img);
    check("component: college resizer failure moves to the full logo", host.querySelector("img")?.getAttribute("src") === WMU_FULL);
    const img2 = host.querySelector("img") as HTMLImageElement | null;
    if (img2) await fail(img2);
    check("component: college last failure -> circle", host.querySelector("img") === null);
  }
  await render(6, { leagueName: "NCAAB", teamGroup: "AWAY", awayTeam: "Broncos", homeTeam: "Texas State Bobcats" });
  await settle();
  check("component: ambiguous college name (two Broncos) -> circle, no image", imgs().length === 0 && host.querySelector("[data-leg-logo='fallback']") !== null);
  await render(7, { leagueName: "NCAAB", teamGroup: "AWAY", awayTeam: "Gaels", homeTeam: "Texas State Bobcats" });
  await settle();
  check(
    "component: mascot-only college name -> circle (ESPN abbreviation), no image",
    imgs().length === 0 && host.querySelector("[data-leg-logo='fallback']")?.textContent === "SMC",
    host.innerHTML
  );
  await render(8, { leagueName: "NCAAB", teamGroup: "HOME", awayTeam: "Texas State Bobcats", homeTeam: "Saint Marys Gaels" });
  await settle();
  check("component: apostrophe-free college name still gets its logo", imgs()[0]?.getAttribute("src")?.includes("/ncaa/500/2608.png") === true);
  check(
    "component: college leagues read only their shared list, once each",
    requests.filter((r) => r.includes("league=basketball_ncaab")).length === 1 && requests.every((r) => r.startsWith("/api/teams/index?league=")),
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
