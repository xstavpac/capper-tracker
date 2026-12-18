import { requireUser } from "@/server/auth";
import { findPrivateClientEntry, getPrivateClientDirectory } from "@/server/data/private-clients";
import { getPortalDailyRollup, getPortalDayPicks, getPortalSourceUserId, type PortalPick } from "@/server/data/portal";
import { recordStatsFromTotals, round2 } from "@/server/data/stats";
import Link from "next/link";
import { clientAccess, daysLeft, PRIVATE_CLIENT_PERIOD_DAYS, PRIVATE_CLIENT_PRICE_USD } from "@/lib/private-client";
import { portalDayList, portalDayToShow, portalRollupFromKey, portalTotalsFrom } from "@/lib/portal";
import { buildPickLabel, formatOdds, marketTag } from "@/lib/pick-display";
import { winUnits } from "@/lib/settle";
import { easternDateKey, formatEastern } from "@/lib/dates";
import { PortalDayNav } from "@/components/portal/portal-day-nav";

// The private client's portal: the source account's record from the client's history start, and its picks one
// Eastern day at a time, read-only. Every number comes from the shared cached reads in server/data/portal.ts.

// The renew notice shows in the last few days of a trial or a paid month.
const PORTAL_RENEW_NOTICE_DAYS = 5;

function dayLabel(key: string, todayKey: string): string {
  const label = formatEastern(new Date(key + "T12:00:00.000Z"), { weekday: "short", month: "short", day: "numeric" });
  return key === todayKey ? `Today, ${label}` : label;
}

function signedUnits(n: number): string {
  const r = round2(n);
  return (r > 0 ? "+" : "") + r.toFixed(2) + "u";
}

function pickResultUnits(p: PortalPick): number | null {
  if (p.status === "WIN") return winUnits(p.units, p.odds);
  if (p.status === "LOSS") return -p.units;
  if (p.status === "PUSH") return 0;
  return null;
}

const STATUS_PILL: Record<string, { text: string; cls: string }> = {
  WIN: { text: "Won", cls: "bg-emerald-50 text-emerald-700" },
  LOSS: { text: "Lost", cls: "bg-rose-50 text-rose-700" },
  PUSH: { text: "Push", cls: "bg-slate-100 text-slate-600" },
  PENDING: { text: "Pending", cls: "bg-amber-50 text-amber-700" },
};

function Stat({ label, value, tone }: { label: string; value: string; tone?: "pos" | "neg" }) {
  const color = tone === "pos" ? "text-emerald-600" : tone === "neg" ? "text-rose-600" : "text-slate-900";
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
    </div>
  );
}

export default async function PortalPage({ searchParams }: { searchParams: { day?: string } }) {
  const user = await requireUser();
  const entry = await findPrivateClientEntry(user.email);
  if (!entry) return null;

  const now = new Date();
  const accessUntil = new Date(entry.accessUntilMs);
  const access = clientAccess({ status: entry.status, accessUntil }, now);
  const until = formatEastern(accessUntil, { month: "long", day: "numeric", year: "numeric" });

  if (access !== "active") {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8">
        <h1 className="text-2xl font-semibold text-slate-900">Your membership isn&apos;t active</h1>
        {access === "paused" ? (
          <p className="mt-2 text-slate-600">Your access is paused right now. Message the person who invited you to get it going again.</p>
        ) : (
          <>
            <p className="mt-2 text-slate-600">
              Your access ended on {until}. Keep following the picks for ${PRIVATE_CLIENT_PRICE_USD} for {PRIVATE_CLIENT_PERIOD_DAYS} days.
            </p>
            <Link
              href="/portal/membership"
              className="mt-5 inline-flex h-11 items-center justify-center rounded-full bg-brand-600 px-6 text-sm font-semibold text-white hover:bg-brand-700"
            >
              Continue for ${PRIVATE_CLIENT_PRICE_USD}
            </Link>
          </>
        )}
      </div>
    );
  }

  const sourceId = await getPortalSourceUserId();
  if (!sourceId) {
    return <p className="text-slate-600">Your picks aren&apos;t available right now. Please check back soon.</p>;
  }

  const directory = await getPrivateClientDirectory();
  const rollup = await getPortalDailyRollup(sourceId, portalRollupFromKey(directory.map((c) => c.historyFromKey), entry.historyFromKey));
  const record = recordStatsFromTotals(portalTotalsFrom(rollup, entry.historyFromKey));
  const days = portalDayList(rollup, entry.historyFromKey, now);
  const day = portalDayToShow(searchParams.day, days, now);
  const picks = day ? await getPortalDayPicks(sourceId, day) : [];
  const dayRow = day ? rollup.find((r) => r.day === day) : undefined;

  const todayKey = easternDateKey(now);
  const labels = Object.fromEntries(days.map((d) => [d, dayLabel(d, todayKey)]));
  const left = daysLeft(accessUntil, now);
  const since = formatEastern(new Date(entry.historyFromKey + "T12:00:00.000Z"), { month: "long", day: "numeric", year: "numeric" });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Your record</h1>
          <p className="mt-1 text-sm text-slate-500">Every graded pick since {since}.</p>
        </div>
        <p className="text-sm text-slate-500">
          Access until {until} ({left} {left === 1 ? "day" : "days"} left) ·{" "}
          <Link href="/portal/membership" className="font-medium text-brand-700 hover:underline">
            Extend
          </Link>
        </p>
      </div>

      {left <= PORTAL_RENEW_NOTICE_DAYS && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
          <p className="text-sm text-amber-900">
            Your access ends in {left} {left === 1 ? "day" : "days"}. Keep it going for ${PRIVATE_CLIENT_PRICE_USD} for {PRIVATE_CLIENT_PERIOD_DAYS} days.
          </p>
          <Link href="/portal/membership" className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
            Continue
          </Link>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Record" value={`${record.wins}-${record.losses}-${record.pushes}`} />
        <Stat label="Win rate" value={`${round2(record.winPct).toFixed(1)}%`} />
        <Stat label="Units" value={signedUnits(record.netUnits)} tone={record.netUnits > 0 ? "pos" : record.netUnits < 0 ? "neg" : undefined} />
        <Stat label="ROI" value={`${record.roi.toFixed(1)}%`} tone={record.roi > 0 ? "pos" : record.roi < 0 ? "neg" : undefined} />
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Picks</h2>
            {dayRow && (
              <p className="text-sm text-slate-500">
                {dayRow.wins}-{dayRow.losses}-{dayRow.pushes}
                {dayRow.pending > 0 ? `, ${dayRow.pending} pending` : ""} ·{" "}
                {signedUnits(dayRow.unitsWon - dayRow.unitsLost)}
              </p>
            )}
          </div>
          {day && <PortalDayNav days={days} current={day} labels={labels} />}
        </div>

        {picks.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No picks yet. New picks show here as they&apos;re posted.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {picks.map((p) => {
              const gameTime = new Date(p.gameTimeMs);
              const result = pickResultUnits(p);
              const pill = STATUS_PILL[p.status] ?? STATUS_PILL.PENDING;
              const label = buildPickLabel({ ...p, capperId: "", gameTime });
              return (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="w-16 shrink-0 text-xs text-slate-500">
                    <div className="font-medium text-slate-700">{p.sportName}</div>
                    <div>{formatEastern(gameTime, { hour: "numeric", minute: "2-digit" })}</div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-900">
                      {label}
                      {p.betType !== "MLP" && <span className="font-normal text-slate-500"> · {marketTag(p)}</span>}
                    </div>
                    {p.betType !== "MLP" && (
                      <div className="truncate text-xs text-slate-500">
                        {p.awayTeam} @ {p.homeTeam}
                      </div>
                    )}
                  </div>
                  <div className="hidden w-20 shrink-0 text-right text-sm text-slate-700 sm:block">
                    {formatOdds(p.odds)} · {round2(p.units)}u
                  </div>
                  <div className="w-24 shrink-0 text-right">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${pill.cls}`}>{pill.text}</span>
                    {result !== null && (
                      <div className={`mt-0.5 text-xs font-medium ${result > 0 ? "text-emerald-600" : result < 0 ? "text-rose-600" : "text-slate-500"}`}>
                        {signedUnits(result)}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="text-center text-xs text-slate-400">Times are Eastern. Results update as games are graded.</p>
    </div>
  );
}
