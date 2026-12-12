import { requireUser } from "@/server/auth";
import { getCapperRoster } from "@/server/data/capper-roster";
import { PARLAY_SPORTS } from "@/server/data/odds";
import { loadMyParlays } from "@/server/data/my-parlays";
import { ThemedPage } from "@/components/dashboard/themed-page";
import { ParlayBanner } from "@/components/parlay/parlay-banner";
import { ParlayWorkspace } from "@/components/parlay/parlay-workspace";
import { MyParlaysProvider } from "@/components/parlay/my-parlays-provider";
import { MyParlaysPanel } from "@/components/parlay/my-parlays-panel";

// The Parlay Generator: one card (generator-card.tsx) that builds a parlay
// from the user's slip picks plus the best qualified picks from their cappers -
// on the full slate, or only on the games they targeted on Live - with its
// Hedge and Contrarian, and Send to FanDuel.
//
// My Parlays (the parlays the user opened on FanDuel from here): read once per page load - the tickets from the
// per-user Data Cache entry, their pick legs' statuses by id - and refreshed by the client after a save or delete.
export default async function ParlayPage() {
  const user = await requireUser();
  // The Favorites only star's "no favorites yet" note. The cached roster (shared with /picks and
  // /live, cleared on every favorite toggle) - no query of its own on a cache hit.
  const [roster, myParlays] = await Promise.all([getCapperRoster(user.id), loadMyParlays(user.id)]);
  const hasFavorites = roster.some((c) => c.isFavorite);

  return (
    <MyParlaysProvider initial={myParlays}>
      <ParlayBanner />
      <ThemedPage>
        <ParlayWorkspace leagues={PARLAY_SPORTS.map((s) => s.label)} hasFavorites={hasFavorites} />
      </ThemedPage>
      <MyParlaysPanel leagues={PARLAY_SPORTS.map((s) => s.label)} />
    </MyParlaysProvider>
  );
}
