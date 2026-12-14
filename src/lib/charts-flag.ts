// The Charts page's on/off switch. Charts is off unless the Vercel env var NEXT_PUBLIC_CHARTS_ENABLED is
// exactly "true": it then shows in every nav (header tabs, the menu's nav list, the phone tab bar) and
// /charts renders. Off, it is in no nav and /charts redirects to /dashboard before any read, so none of
// its code reaches the browser. All Charts code stays in the repo. NEXT_PUBLIC_ values are inlined at
// build time, so a change takes effect on the next deploy.
export const CHARTS_ENABLED = process.env.NEXT_PUBLIC_CHARTS_ENABLED === "true";
