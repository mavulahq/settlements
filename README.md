# MAVULA Settlements

`@mavula/settlements` owns payment process state, webhook dedupe,
reconciliation candidates and guarded settlement outbox records.

Legacy alias: `fpay`.

## Responsibilities

- Durable payment process state.
- Idempotency by tenant and idempotency key.
- Webhook dedupe by provider reference and event id.
- Signed webhook ingest via `verifyAndRecordWebhook` (HTTP adapters must not call `recordWebhook` directly).
- Tenant-scoped expiry/reconciliation (`tenantId` or explicit `allTenants: true`).
- Reconciliation candidates and process metrics.
- Guarded `payments.settlement_completed` outbox events.

## Development

```bash
pnpm --filter @mavula/settlements build
pnpm --filter @mavula/settlements test
```

License: AGPL-3.0-only.
