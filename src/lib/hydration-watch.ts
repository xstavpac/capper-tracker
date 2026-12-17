// What React replaced when a hydration error (#418/#422/#423/#425) fires, for the client error report.
//
// React 18's production build says only "text content does not match" and never which text, and the errors come
// from one iPhone we can't open. HYDRATION_WATCH_SCRIPT runs in the root layout's <head>, before any page script,
// and watches the DOM with a MutationObserver for the page's first 30 seconds:
// - edits made after the HTML finished parsing but before React touched the page (a browser feature or extension
//   rewriting text) are kept in `early`, at most 5 batches of 200 characters each;
// - when React reports a hydration error, the DOM changes of that same commit (React throwing away the server's
//   HTML and rendering its own) are read synchronously with takeRecords(), so `removed` is the server's text and
//   `added` the client's.
// summarizeHydration() turns that into one short line: where the server and client text first differ, plus any
// early edit. It goes into the report's `hydration` field and the "[client-error]" log line only: no database.
//
// Comment nodes are skipped: React's Suspense markers (<!--$-->, <!--/$-->) are comments whose text ("$") would
// otherwise make every server/client diff start at its first character.
//
// The script is plain ES5 and never throws (a reporting aid must not break the page).

export const HYDRATION_ERROR_NUMBERS = [418, 422, 423, 425];
export const HYDRATION_MAX = 600;
// Text kept per side of one batch.
const TEXT_MAX = 20000;
const CONTEXT = 40;
const SPAN = 80;

export type HydrationEdit = { ms: number; removed: string; added: string; changed: string[] };
export type HydrationSnapshot = { early: HydrationEdit[]; removed: string; added: string; changed: string[] };

declare global {
  interface Window {
    __bvHydration?: { early: HydrationEdit[]; take: () => HydrationSnapshot };
  }
}

export const HYDRATION_WATCH_SCRIPT = `(function(){try{
var M=${TEXT_MAX},t0=Date.now(),last=null;
function grab(rs){var rem="",add="",ch=[];for(var i=0;i<rs.length;i++){var r=rs[i];
if(r.type==="characterData"){if(r.target.nodeType===8)continue;if(ch.length<5)ch.push(String(r.oldValue).slice(0,80)+" -> "+String(r.target.data).slice(0,80));continue}
for(var j=0;j<r.removedNodes.length;j++){if(r.removedNodes[j].nodeType===8)continue;var x=r.removedNodes[j].textContent;if(x&&rem.length<M)rem+=x.slice(0,M-rem.length)}
for(j=0;j<r.addedNodes.length;j++){if(r.addedNodes[j].nodeType===8)continue;var y=r.addedNodes[j].textContent;if(y&&add.length<M)add+=y.slice(0,M-add.length)}}
return{removed:rem,added:add,changed:ch}}
var L={early:[],take:null};
var o=new MutationObserver(function(rs){if(document.readyState==="loading"||L.early.length>=5)return;var g=grab(rs);
if(g.removed||g.added||g.changed.length)L.early.push({ms:Date.now()-t0,removed:g.removed.slice(0,200),added:g.added.slice(0,200),changed:g.changed.slice(0,3)})});
o.observe(document.documentElement,{subtree:true,childList:true,characterData:true,characterDataOldValue:true});
L.take=function(){var g=grab(o.takeRecords());if(g.removed||g.added||g.changed.length)last=g;var s=last||{removed:"",added:"",changed:[]};
return{early:L.early.slice(),removed:s.removed,added:s.added,changed:s.changed}};
window.__bvHydration=L;setTimeout(function(){o.disconnect()},30000);
}catch(e){}})();`;

const oneLine = (s: string) => s.replace(/\s+/g, " ");

// Where two texts first differ, with a little of what comes before: `…before[from here]`.
export function firstDifference(server: string, client: string): { server: string; client: string } | null {
  const a = oneLine(server);
  const b = oneLine(client);
  if (a === b) return null;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const start = Math.max(0, i - CONTEXT);
  const show = (s: string) => (start > 0 ? "…" : "") + s.slice(start, i) + "[" + s.slice(i, i + SPAN) + "]";
  return { server: show(a), client: show(b) };
}

export function summarizeHydration(snap: HydrationSnapshot | null | undefined): string | null {
  if (!snap) return null;
  const parts: string[] = [];
  const diff = firstDifference(snap.removed, snap.added);
  if (diff) parts.push(`server "${diff.server}" client "${diff.client}"`);
  else if (snap.removed || snap.added) parts.push("replaced text identical");
  if (snap.changed.length) parts.push(`text edits: ${snap.changed.slice(0, 2).map(oneLine).join(" | ")}`);
  const early = snap.early[0];
  if (early) {
    const what = [early.removed && `removed "${oneLine(early.removed).slice(0, 80)}"`, early.added && `added "${oneLine(early.added).slice(0, 80)}"`, early.changed[0] && `edited "${oneLine(early.changed[0])}"`].filter(Boolean).join(", ");
    parts.push(`before hydration (${snap.early.length} batch${snap.early.length === 1 ? "" : "es"}, first at ${Math.round(early.ms)}ms): ${what}`);
  }
  if (!parts.length) return null;
  const line = parts.join("; ");
  return line.length > HYDRATION_MAX ? line.slice(0, HYDRATION_MAX) : line;
}

// The browser side: the summary for a hydration error, or null for any other error or when the watch isn't there.
export function hydrationSummaryFor(reactError: number | null): string | null {
  try {
    if (reactError === null || !HYDRATION_ERROR_NUMBERS.includes(reactError)) return null;
    if (typeof window === "undefined" || !window.__bvHydration) return null;
    return summarizeHydration(window.__bvHydration.take());
  } catch {
    return null;
  }
}
