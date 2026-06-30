CREATE TABLE IF NOT EXISTS "payment_processes" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "correlationId" TEXT NOT NULL,
  "rail" TEXT NOT NULL,
  "amount" JSONB NOT NULL,
  "payer" JSONB NOT NULL,
  "payee" JSONB NOT NULL,
  "providerReference" TEXT,
  "state" TEXT NOT NULL,
  "failureReason" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "expiresAt" TIMESTAMPTZ,
  "settledAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "payment_processes_tenant_idempotency_key"
  ON "payment_processes" ("tenantId", "idempotencyKey");

CREATE UNIQUE INDEX IF NOT EXISTS "payment_processes_tenant_provider_reference"
  ON "payment_processes" ("tenantId", "providerReference");

CREATE INDEX IF NOT EXISTS "payment_processes_tenant_state"
  ON "payment_processes" ("tenantId", "state");

CREATE TABLE IF NOT EXISTS "payment_webhook_receipts" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "providerReference" TEXT NOT NULL,
  "providerEventId" TEXT NOT NULL,
  "processId" TEXT,
  "status" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "receivedAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "payment_webhook_receipts_tenant_provider_event"
  ON "payment_webhook_receipts" ("tenantId", "providerReference", "providerEventId");

CREATE INDEX IF NOT EXISTS "payment_webhook_receipts_tenant_process"
  ON "payment_webhook_receipts" ("tenantId", "processId");

CREATE TABLE IF NOT EXISTS "payment_outbox_events" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "processId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "availableAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "publishedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "payment_outbox_events_tenant_status_available"
  ON "payment_outbox_events" ("tenantId", "status", "availableAt");

CREATE INDEX IF NOT EXISTS "payment_outbox_events_tenant_process"
  ON "payment_outbox_events" ("tenantId", "processId");
