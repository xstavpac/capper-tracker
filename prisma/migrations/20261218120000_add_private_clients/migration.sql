-- Private Clients: emails the admin has given read-only access to the source account's picks (/admin/private-clients).
-- New table only; nothing else changes and no rows are added.
CREATE TYPE "PrivateClientStatus" AS ENUM ('ACTIVE', 'PAUSED');

CREATE TABLE "private_clients" (
    "id"          TEXT NOT NULL,
    "email"       TEXT NOT NULL,
    "status"      "PrivateClientStatus" NOT NULL DEFAULT 'ACTIVE',
    "historyFrom" DATE NOT NULL,
    "accessUntil" TIMESTAMP(3) NOT NULL,
    "note"        TEXT,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL,
    CONSTRAINT "private_clients_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "private_clients_email_key" ON "private_clients"("email");

-- Server-only table: RLS on, no policies.
ALTER TABLE "private_clients" ENABLE ROW LEVEL SECURITY;
