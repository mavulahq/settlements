import assert from 'node:assert/strict';
import test from 'node:test';

import { assertValidPaymentRequest } from '../dist/index.js';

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
