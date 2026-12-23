-- A private client's favorite marks on the source account's cappers (read live, not owned; viewer-scope.ts).
-- Small: one row per favorite a client sets. Both FKs cascade, so a deleted capper or account takes its rows along.
CREATE TABLE "client_capper_favorites" (
    "userId"    TEXT NOT NULL,
    "capperId"  TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "client_capper_favorites_pkey" PRIMARY KEY ("userId", "capperId")
);
CREATE INDEX "client_capper_favorites_capperId_idx" ON "client_capper_favorites"("capperId");
ALTER TABLE "client_capper_favorites" ADD CONSTRAINT "client_capper_favorites_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_capper_favorites" ADD CONSTRAINT "client_capper_favorites_capperId_fkey" FOREIGN KEY ("capperId") REFERENCES "cappers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Server-only table: RLS on, no policies.
ALTER TABLE "client_capper_favorites" ENABLE ROW LEVEL SECURITY;
