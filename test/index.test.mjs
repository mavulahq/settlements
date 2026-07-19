import assert from 'node:assert/strict';
import test from 'node:test';

import { createHmac } from 'node:crypto';

import {
  MemoryPaymentProcessStore,
  PaymentProcessManager,
  assertValidPaymentRequest,
  verifyAndRecordWebhook,
  verifyWebhookSignature
} from '../dist/index.js';

test('validates a payment request foundation contract', () => {
  const request = {
    tenantId: 'tenant_mz_001',
    idempotencyKey: 'idem_001',
    rail: 'mpesa',
    amount: {
      currency: 'MZN',
      valueMinor: 15000
    },
    payer: {
      accountRef: 'customer_001',
      phoneNumber: '+258840000000'
    },
    payee: {
      accountRef: 'merchant_001'
    }
  };

  assert.equal(assertValidPaymentRequest(request), request);
});

test('rejects non-positive payment amounts', () => {
  assert.throws(
    () =>
      assertValidPaymentRequest({
        tenantId: 'tenant_mz_001',
        idempotencyKey: 'idem_002',
        rail: 'mpesa',
        amount: {
          currency: 'MZN',
          valueMinor: 0
        },
        payer: {
          accountRef: 'customer_001'
        },
        payee: {
          accountRef: 'merchant_001'
        }
      }),
    /positive integer/
  );
});

test('rejects unsupported payment rails', () => {
  assert.throws(
    () =>
      assertValidPaymentRequest({
        tenantId: 'tenant_mz_001',
        idempotencyKey: 'idem_rail_001',
        rail: 'unsupported',
        amount: {
          currency: 'MZN',
          valueMinor: 15000
        },
        payer: {
          accountRef: 'customer_001'
        },
        payee: {
          accountRef: 'merchant_001'
        }
      }),
    /unsupported rail/
  );
});

test('creates payment processes idempotently', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  const input = paymentInput({
    idempotencyKey: 'idem_process_001',
    providerReference: 'mpesa_ref_001'
  });

  const first = await manager.start(input);
  const second = await manager.start(input);

  assert.equal(first.id, second.id);
  assert.equal(first.state, 'PROVIDER_PENDING');
  assert.equal((await manager.metrics({ tenantId: input.tenantId })).active, 1);
});

test('rejects conflicting idempotency key reuse', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  const input = paymentInput({
    idempotencyKey: 'idem_process_conflict_001',
    providerReference: 'mpesa_ref_conflict_001'
  });
  await manager.start(input);

  await assert.rejects(
    () =>
      manager.start({
        ...input,
        amount: {
          currency: 'MZN',
          valueMinor: 16000
        }
      }),
    /different payment request/
  );

  await assert.rejects(
    () =>
      manager.start({
        ...input,
        providerReference: 'mpesa_ref_conflict_002'
      }),
    /different providerReference/
  );
});

test('attaches provider references after process creation', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  const process = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_attach_001'
    })
  );
  const attached = await manager.attachProviderReference({
    tenantId: 'tenant_mz_001',
    idempotencyKey: 'idem_attach_001',
    providerReference: 'mpesa_ref_attach_001'
  });
  const settled = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_attach_001',
    providerEventId: 'provider_event_attach_001',
    status: 'succeeded'
  });

  assert.equal(process.state, 'PENDING');
  assert.equal(attached.state, 'PROVIDER_PENDING');
  assert.equal(settled.state, 'SETTLED');
});

test('rejects duplicate provider references in memory store', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_duplicate_ref_001',
      providerReference: 'mpesa_ref_duplicate_001'
    })
  );

  await assert.rejects(
    () =>
      manager.start(
        paymentInput({
          idempotencyKey: 'idem_duplicate_ref_002',
          providerReference: 'mpesa_ref_duplicate_001'
        })
      ),
    /providerReference/
  );
});

test('deduplicates repeated provider webhooks', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_webhook_001',
      providerReference: 'mpesa_ref_002'
    })
  );

  const first = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_002',
    providerEventId: 'provider_event_001',
    status: 'succeeded'
  });
  const second = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_002',
    providerEventId: 'provider_event_001',
    status: 'failed',
    failureReason: 'duplicate-status-must-be-ignored'
  });

  assert.equal(first.id, second.id);
  assert.equal(second.state, 'SETTLED');
  assert.equal(second.failureReason, undefined);
});

test('replays duplicate webhook receipts without losing transitions', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z'),
    settlementOutboxEnabled: true
  });

  const process = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_webhook_replay_001',
      providerReference: 'mpesa_ref_replay_001'
    })
  );
  await store.createWebhookReceipt({
    id: 'receipt_replay_001',
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_replay_001',
    providerEventId: 'provider_event_replay_001',
    processId: process.id,
    status: 'succeeded',
    payload: {},
    receivedAt: new Date('2026-06-30T09:00:00.000Z'),
    createdAt: new Date('2026-06-30T09:00:00.000Z')
  });

  const first = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_replay_001',
    providerEventId: 'provider_event_replay_001',
    status: 'failed',
    failureReason: 'duplicate-status-must-be-ignored'
  });
  const second = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_replay_001',
    providerEventId: 'provider_event_replay_001',
    status: 'failed',
    failureReason: 'duplicate-status-must-be-ignored'
  });

  assert.equal(first.state, 'SETTLED');
  assert.deepEqual(first.settledAt, new Date('2026-06-30T10:00:00.000Z'));
  assert.equal(second.state, 'SETTLED');
  assert.equal((await manager.metrics({ tenantId: 'tenant_mz_001' })).outboxPending, 1);
});

test('ignores failure reasons on no-op webhooks', async () => {
  const store = new MemoryPaymentProcessStore();
  let currentTime = new Date('2026-06-30T10:00:00.000Z');
  const manager = new PaymentProcessManager(store, {
    now: () => currentTime
  });

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_noop_failure_reason_001',
      providerReference: 'mpesa_ref_noop_failure_reason_001'
    })
  );
  const settled = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_noop_failure_reason_001',
    providerEventId: 'provider_event_noop_001',
    status: 'succeeded'
  });

  currentTime = new Date('2026-06-30T11:00:00.000Z');
  const replay = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_noop_failure_reason_001',
    providerEventId: 'provider_event_noop_002',
    status: 'succeeded',
    failureReason: 'ignored-on-noop'
  });

  assert.equal(replay.state, 'SETTLED');
  assert.equal(replay.failureReason, undefined);
  assert.deepEqual(replay.settledAt, settled.settledAt);
});

test('marks inconsistent terminal updates for compensation', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_transition_001',
      providerReference: 'mpesa_ref_003'
    })
  );
  await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_003',
    providerEventId: 'provider_event_002',
    status: 'succeeded'
  });

  const result = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_003',
    providerEventId: 'provider_event_003',
    status: 'failed'
  });

  assert.equal(result.state, 'COMPENSATION_REQUIRED');
  assert.equal((await manager.metrics({ tenantId: 'tenant_mz_001' })).compensationRequired, 1);
});

test('updates failure reasons on distinct failed webhooks', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_failed_reason_001',
      providerReference: 'mpesa_ref_failed_reason_001'
    })
  );
  await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_failed_reason_001',
    providerEventId: 'provider_event_failed_reason_001',
    status: 'failed'
  });

  const result = await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_failed_reason_001',
    providerEventId: 'provider_event_failed_reason_002',
    status: 'failed',
    failureReason: 'provider-final-failure'
  });

  assert.equal(result.state, 'FAILED');
  assert.equal(result.failureReason, 'provider-final-failure');
});

test('expires overdue active processes', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  const process = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_expire_001',
      providerReference: 'mpesa_ref_004',
      expiresAt: new Date('2026-06-30T09:00:00.000Z')
    })
  );

  const result = await manager.expireOverdue({
    tenantId: 'tenant_mz_001',
    now: new Date('2026-06-30T11:00:00.000Z')
  });
  const stored = await store.findProcessByIdempotencyKey('tenant_mz_001', process.idempotencyKey);

  assert.equal(result.expired, 1);
  assert.equal(stored?.state, 'EXPIRED');
});

test('rejects expireOverdue and reconcile without tenant scope', async () => {
  const manager = new PaymentProcessManager(new MemoryPaymentProcessStore());
  await assert.rejects(() => manager.expireOverdue({}), /tenantId is required unless allTenants is true/);
  await assert.rejects(() => manager.reconcile({}), /tenantId is required unless allTenants is true/);
});

test('allows expireOverdue across tenants only with allTenants', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_expire_all_001',
      providerReference: 'mpesa_ref_expire_all_001',
      expiresAt: new Date('2026-06-30T09:00:00.000Z')
    })
  );

  const result = await manager.expireOverdue({
    allTenants: true,
    now: new Date('2026-06-30T11:00:00.000Z')
  });
  assert.equal(result.expired, 1);
});

test('verifies webhook signatures before recording', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);
  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_signed_webhook_001',
      providerReference: 'mpesa_ref_signed_001'
    })
  );

  const rawBody = JSON.stringify({ provider_reference: 'mpesa_ref_signed_001', status: 'succeeded' });
  const secret = 'webhook-secret';
  const signature = createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(verifyWebhookSignature(rawBody, signature, secret), true);
  assert.equal(verifyWebhookSignature(rawBody, 'deadbeef', secret), false);

  await assert.rejects(
    () =>
      verifyAndRecordWebhook(manager, {
        rawBody,
        signature: 'invalid',
        secret,
        tenantId: 'tenant_mz_001',
        providerReference: 'mpesa_ref_signed_001',
        providerEventId: 'provider_event_signed_001',
        status: 'succeeded'
      }),
    /webhook signature verification failed/
  );

  const settled = await verifyAndRecordWebhook(manager, {
    rawBody,
    signature,
    secret,
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_signed_001',
    providerEventId: 'provider_event_signed_001',
    status: 'succeeded'
  });
  assert.equal(settled.state, 'SETTLED');
});

test('reconciles only selected candidates', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  const first = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_reconcile_limit_001',
      providerReference: 'mpesa_ref_reconcile_limit_001',
      expiresAt: new Date('2026-06-30T09:00:00.000Z')
    })
  );
  const second = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_reconcile_limit_002',
      providerReference: 'mpesa_ref_reconcile_limit_002',
      expiresAt: new Date('2026-06-30T09:00:00.000Z')
    })
  );

  const result = await manager.reconcile({
    tenantId: 'tenant_mz_001',
    limit: 1
  });
  const firstStored = await store.findProcessByIdempotencyKey('tenant_mz_001', first.idempotencyKey);
  const secondStored = await store.findProcessByIdempotencyKey('tenant_mz_001', second.idempotencyKey);

  assert.equal(result.checked, 1);
  assert.equal(result.updated, 1);
  assert.equal(firstStored?.state, 'EXPIRED');
  assert.equal(secondStored?.state, 'PROVIDER_PENDING');
});

test('reconciles overdue candidates before non-overdue active processes', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z')
  });

  const future = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_reconcile_future_001',
      providerReference: 'mpesa_ref_reconcile_future_001',
      expiresAt: new Date('2026-06-30T12:00:00.000Z')
    })
  );
  const overdue = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_reconcile_overdue_001',
      providerReference: 'mpesa_ref_reconcile_overdue_001',
      expiresAt: new Date('2026-06-30T09:00:00.000Z')
    })
  );

  const result = await manager.reconcile({
    tenantId: 'tenant_mz_001',
    limit: 1
  });
  const futureStored = await store.findProcessByIdempotencyKey('tenant_mz_001', future.idempotencyKey);
  const overdueStored = await store.findProcessByIdempotencyKey('tenant_mz_001', overdue.idempotencyKey);

  assert.equal(result.checked, 1);
  assert.equal(result.updated, 1);
  assert.equal(futureStored?.state, 'PROVIDER_PENDING');
  assert.equal(overdueStored?.state, 'EXPIRED');
});

test('keeps settlement outbox disabled by default', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store);

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_outbox_001',
      providerReference: 'mpesa_ref_005'
    })
  );
  await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_005',
    providerEventId: 'provider_event_004',
    status: 'succeeded'
  });

  assert.equal((await manager.metrics({ tenantId: 'tenant_mz_001' })).outboxPending, 0);
});

test('creates canonical settlement completed outbox events', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z'),
    settlementOutboxEnabled: true
  });

  const process = await manager.start(
    paymentInput({
      idempotencyKey: 'idem_settlement_event_001',
      providerReference: 'mpesa_ref_settlement_event_001',
      amount: { currency: 'MZN', valueMinor: 15025 }
    })
  );
  await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_settlement_event_001',
    providerEventId: 'provider_event_settlement_event_001',
    status: 'succeeded'
  });

  const claimed = await manager.claimOutboxEvents({
    lockedBy: 'publisher_001',
    now: new Date('2026-06-30T10:01:00.000Z'),
    leaseMs: 30_000
  });

  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].eventType, 'payments.settlement_completed');
  assert.equal(claimed[0].payload.event_type, 'payments.settlement_completed');
  assert.equal(claimed[0].payload.event_version, 1);
  assert.equal(claimed[0].payload.tenant_id, 'tenant_mz_001');
  assert.deepEqual(claimed[0].payload.aggregate, {
    type: 'settlement',
    id: process.id,
    version: 1
  });
  assert.equal(claimed[0].payload.correlation_id, 'corr_process_default');
  assert.equal(claimed[0].payload.metadata.producer, 'settlements');
  assert.deepEqual(claimed[0].payload.payload, {
    settlement_id: process.id,
    payment_process_id: process.id,
    provider_reference: 'mpesa_ref_settlement_event_001',
    rail: 'mpesa',
    money: { amount: '150.25', currency: 'MZN' },
    settled_at: '2026-06-30T10:00:00.000Z',
    reconciliation_status: 'MATCHED'
  });
  assert.equal((await manager.metrics({ tenantId: 'tenant_mz_001' })).outboxPublishing, 1);

  await manager.markOutboxEventPublishedById(claimed[0].id, 'publisher_001', new Date('2026-06-30T10:02:00.000Z'));
  const metrics = await manager.metrics({ tenantId: 'tenant_mz_001' });
  assert.equal(metrics.outboxPending, 0);
  assert.equal(metrics.outboxPublishing, 0);
  assert.equal(metrics.outboxPublished, 1);
});

test('retries and fails settlement outbox events', async () => {
  const store = new MemoryPaymentProcessStore();
  const manager = new PaymentProcessManager(store, {
    now: () => new Date('2026-06-30T10:00:00.000Z'),
    settlementOutboxEnabled: true
  });

  await manager.start(
    paymentInput({
      idempotencyKey: 'idem_settlement_retry_001',
      providerReference: 'mpesa_ref_settlement_retry_001'
    })
  );
  await manager.recordWebhook({
    tenantId: 'tenant_mz_001',
    providerReference: 'mpesa_ref_settlement_retry_001',
    providerEventId: 'provider_event_settlement_retry_001',
    status: 'succeeded'
  });

  const first = (await manager.claimOutboxEvents({
    lockedBy: 'publisher_retry',
    now: new Date('2026-06-30T10:01:00.000Z'),
    leaseMs: 30_000
  }))[0];
  await manager.markOutboxEventFailed(first, new Error('transport unavailable'), new Date('2026-06-30T10:01:01.000Z'));

  assert.equal((await manager.claimOutboxEvents({
    lockedBy: 'publisher_retry',
    now: new Date('2026-06-30T10:01:01.500Z'),
    leaseMs: 30_000
  })).length, 0);

  const second = (await manager.claimOutboxEvents({
    lockedBy: 'publisher_retry',
    now: new Date('2026-06-30T10:01:02.000Z'),
    leaseMs: 30_000
  }))[0];
  assert.equal(second.attempts, 2);
  await manager.markOutboxEventFailed(second, new Error('transport unavailable'), new Date('2026-06-30T10:01:03.000Z'));

  const third = (await manager.claimOutboxEvents({
    lockedBy: 'publisher_retry',
    now: new Date('2026-06-30T10:01:05.000Z'),
    leaseMs: 30_000
  }))[0];
  assert.equal(third.attempts, 3);
  await manager.markOutboxEventFailed(third, new Error('transport unavailable'), new Date('2026-06-30T10:01:06.000Z'));

  const metrics = await manager.metrics({ tenantId: 'tenant_mz_001' });
  assert.equal(metrics.outboxPending, 0);
  assert.equal(metrics.outboxFailed, 1);
});

function paymentInput(overrides = {}) {
  return {
    tenantId: 'tenant_mz_001',
    idempotencyKey: overrides.idempotencyKey || 'idem_process_default',
    correlationId: overrides.correlationId || 'corr_process_default',
    rail: 'mpesa',
    amount: overrides.amount || {
      currency: 'MZN',
      valueMinor: 15000
    },
    payer: overrides.payer || {
      accountRef: 'customer_001',
      phoneNumber: '+258840000000'
    },
    payee: overrides.payee || {
      accountRef: 'merchant_001'
    },
    metadata: overrides.metadata,
    providerReference: overrides.providerReference,
    expiresAt: overrides.expiresAt
  };
}
