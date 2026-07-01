ALTER TABLE "payment_outbox_events"
  ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "lockedUntil" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "lockedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "failedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "lastError" TEXT;

CREATE INDEX IF NOT EXISTS "payment_outbox_events_publish_claim"
  ON "payment_outbox_events" ("status", "availableAt", "createdAt");
