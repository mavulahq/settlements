CREATE UNIQUE INDEX IF NOT EXISTS "payment_outbox_events_tenant_process_event_type"
  ON "payment_outbox_events" ("tenantId", "processId", "eventType");
