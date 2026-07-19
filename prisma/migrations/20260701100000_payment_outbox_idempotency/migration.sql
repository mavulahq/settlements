WITH ranked_outbox_events AS (
  SELECT
    ctid,
    row_number() OVER (
      PARTITION BY "tenantId", "processId", "eventType"
      ORDER BY
        CASE WHEN "status" = 'PUBLISHED' THEN 0 ELSE 1 END,
        "publishedAt" ASC NULLS LAST,
        "createdAt" ASC,
        "id" ASC
    ) AS duplicate_rank
  FROM "payment_outbox_events"
)
DELETE FROM "payment_outbox_events"
WHERE ctid IN (
  SELECT ctid
  FROM ranked_outbox_events
  WHERE duplicate_rank > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS "payment_outbox_events_tenant_process_event_type"
  ON "payment_outbox_events" ("tenantId", "processId", "eventType");
