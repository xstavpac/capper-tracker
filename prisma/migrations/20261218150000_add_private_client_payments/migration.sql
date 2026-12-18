-- Private client crypto payments (NOWPayments): one row per checkout a client starts on /portal/membership.
-- New table only; nothing else changes and no rows are added.
CREATE TABLE "private_client_payments" (
    "id"            TEXT NOT NULL,
    "clientId"      TEXT,
    "email"         TEXT NOT NULL,
    "provider"      TEXT NOT NULL DEFAULT 'nowpayments',
    "invoiceId"     TEXT,
    "invoiceUrl"    TEXT,
    "paymentId"     TEXT,
    "status"        TEXT NOT NULL DEFAULT 'created',
    "priceUsdCents" INTEGER NOT NULL,
    "payCurrency"   TEXT,
    "periodDays"    INTEGER NOT NULL,
    "creditedAt"    TIMESTAMP(3),
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     TIMESTAMP(3) NOT NULL,
    CONSTRAINT "private_client_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "private_client_payments_invoiceId_key" ON "private_client_payments"("invoiceId");
CREATE INDEX "private_client_payments_clientId_createdAt_idx" ON "private_client_payments"("clientId", "createdAt");

-- Removing a client keeps their payment records (clientId becomes NULL).
ALTER TABLE "private_client_payments" ADD CONSTRAINT "private_client_payments_clientId_fkey"
    FOREIGN KEY ("clientId") REFERENCES "private_clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Server-only table: RLS on, no policies.
ALTER TABLE "private_client_payments" ENABLE ROW LEVEL SECURITY;
