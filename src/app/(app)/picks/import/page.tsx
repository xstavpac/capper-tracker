import { requireUser } from "@/server/auth";
import { getOwnCapperRoster } from "@/server/data/capper-roster";
import { getSportsWithLeagues, getPickPlanStatus } from "@/server/data/picks";
import { getCapperNameDecisions } from "@/server/data/capper-name-decisions";
import { getPendingReviewCards } from "@/server/data/ingest-review-queue";
import { getScreenshotReadsLeft } from "@/server/data/screenshot-read";
import { ReviewQueue } from "@/components/import/review-queue";
import { BulkImportForm } from "@/components/dashboard/bulk-import-form";
import { ImportPageHeader } from "@/components/import/import-page-header";
import { PageBanner } from "@/components/dashboard/page-banner";
import { ThemedPage } from "@/components/dashboard/themed-page";
import { SupportedFormatsSection } from "@/components/import/supported-formats";
import { BotAutomationBanner } from "@/components/import/bot-automation-banner";
import { getBotBannerStatus } from "@/server/data/bot-setup";

// Applies to this page's server actions too (the catalog import and its
// previews are invoked from here and inherit the route's limit). A 500-row
// import resolves concurrently and writes in one transaction, so it finishes in
// seconds; 60 s is an explicit ceiling well above that instead of whatever the
// platform default happens to be.
export const maxDuration = 60;

export default async function BulkImportPage() {
  const user = await requireUser();
  const nowMs = Date.now();
  const [cappers, sports, planStatus, reviewCards, nameDecisions, screenshotReadsLeft, botStatus] = await Promise.all([
    getOwnCapperRoster(user.id),
    getSportsWithLeagues(),
    getPickPlanStatus(user.id),
    getPendingReviewCards(user.id),
    getCapperNameDecisions(user.id),
    getScreenshotReadsLeft(user.id),
    getBotBannerStatus(user.id, nowMs),
  ]);

  return (
    <>
    <PageBanner variant="import" title="Catalog Import" motto="PASTE · PARSE · TRACK" />
    <ThemedPage>
      {/* Header + manual single-pick entry: the same PickForm, opened from the header button. */}
      <ImportPageHeader cappers={cappers.map((c) => ({ id: c.id, name: c.name }))} sports={sports} atLimit={planStatus.atLimit} />
      <ReviewQueue initialCards={reviewCards} />
      <BulkImportForm
        existingCapperNames={cappers.map((c) => c.name)}
        nameDecisions={nameDecisions}
        screenshotReadsLeft={screenshotReadsLeft}
      />
      <BotAutomationBanner
        state={botStatus.state}
        lastUsedAtIso={botStatus.lastUsedAt ? botStatus.lastUsedAt.toISOString() : null}
        nowMs={nowMs}
        hasToken={botStatus.state !== "none"}
      />
      <SupportedFormatsSection />
    </ThemedPage>
    </>
  );
}
