ALTER TABLE "payment_webhook_receipts"
  ADD COLUMN IF NOT EXISTS "failureReason" TEXT;
