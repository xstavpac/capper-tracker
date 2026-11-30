// ESPN's NFL game summary, served from the saved box scores in this folder, for
// the prop-grading tests that call the real resolvers with no injected deps. The
// saved files hold the boxscore only; the "this game is final" header ESPN sends
// with them is added here. An event with no saved file is a 404.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mockFetch } from "./mock-fetch";

const SAVED: Record<string, string> = {
  "401872660": "nfl-boxscore-401872660-hou-buf.json",
  "401872658": "nfl-boxscore-401872658-pit-atl.json",
  "401872927": "nfl-boxscore-401872927-min-gb.json",
};

export function mockNflSummary() {
  return mockFetch((url) => {
    if (url.hostname !== "site.api.espn.com" || url.pathname !== "/apis/site/v2/sports/football/nfl/summary") return undefined;
    const file = SAVED[url.searchParams.get("event") ?? ""];
    if (!file) return new Response("", { status: 404 });
    const saved = JSON.parse(readFileSync(join(__dirname, file), "utf8"));
    return { ...saved, header: { competitions: [{ status: { type: { completed: true } } }] } };
  });
}
