export type PaymentRail = 'mpesa' | 'emola' | 'mkesh' | 'bank_transfer';

export interface MoneyAmount {
  currency: 'MZN';
  valueMinor: number;
}

export interface PaymentParty {
  accountRef: string;
  displayName?: string;
  phoneNumber?: string;
}

export interface PaymentRequest {
  tenantId: string;
  idempotencyKey: string;
  rail: PaymentRail;
  amount: MoneyAmount;
  payer: PaymentParty;
  payee: PaymentParty;
  metadata?: Record<string, string>;
}

export interface PaymentResult {
  tenantId: string;
  idempotencyKey: string;
  rail: PaymentRail;
  providerReference: string;
  status: 'pending' | 'succeeded' | 'failed';
  failureReason?: string;
}

export interface PaymentAdapter {
  readonly rail: PaymentRail;
  initiatePayment(request: PaymentRequest): Promise<PaymentResult>;
  verifyPayment(providerReference: string): Promise<PaymentResult>;
}

export function assertValidPaymentRequest(request: PaymentRequest): PaymentRequest {
  if (!request.tenantId.trim()) {
    throw new Error('tenantId is required');
  }

  if (!request.idempotencyKey.trim()) {
    throw new Error('idempotencyKey is required');
  }

  if (!Number.isInteger(request.amount.valueMinor) || request.amount.valueMinor <= 0) {
    throw new Error('amount.valueMinor must be a positive integer');
  }

  return request;
}
