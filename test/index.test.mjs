import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MemoryPaymentProcessStore,
  PaymentProcessManager,
  assertValidPaymentRequest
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
    status: 'succeeded'
  });

  assert.equal(first.id, second.id);
  assert.equal(second.state, 'SETTLED');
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

function paymentInput(overrides = {}) {
  return {
    tenantId: 'tenant_mz_001',
    idempotencyKey: overrides.idempotencyKey || 'idem_process_default',
    correlationId: overrides.correlationId || 'corr_process_default',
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
    },
    providerReference: overrides.providerReference,
    expiresAt: overrides.expiresAt
  };
}
