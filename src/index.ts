import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Pool } from 'pg';
import type { PoolClient, PoolConfig } from 'pg';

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

export type PaymentProcessState =
  | 'PENDING'
  | 'PROVIDER_PENDING'
  | 'SETTLED'
  | 'FAILED'
  | 'EXPIRED'
  | 'COMPENSATION_REQUIRED';

export type PaymentWebhookStatus = 'pending' | 'succeeded' | 'failed';

export interface AttachProviderReferenceInput {
  tenantId: string;
  idempotencyKey: string;
  providerReference: string;
}

export interface StartPaymentProcessInput extends PaymentRequest {
  correlationId: string;
  providerReference?: string;
  expiresAt?: Date;
}

export interface RecordPaymentWebhookInput {
  tenantId: string;
  providerReference: string;
  providerEventId: string;
  status: PaymentWebhookStatus;
  failureReason?: string;
  payload?: Record<string, unknown>;
  receivedAt?: Date;
}

export interface VerifyAndRecordWebhookInput extends RecordPaymentWebhookInput {
  rawBody: string | Buffer;
  signature: string;
  secret: string;
}

export interface TenantScopedExpiryInput {
  tenantId?: string;
  allTenants?: boolean;
  now?: Date;
}

export interface TenantScopedReconcileInput {
  tenantId?: string;
  allTenants?: boolean;
  limit?: number;
}

export interface PaymentProcessStatus {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  correlationId: string;
  rail: PaymentRail;
  amount: MoneyAmount;
  payer: PaymentParty;
  payee: PaymentParty;
  providerReference?: string;
  state: PaymentProcessState;
  failureReason?: string;
  metadata: Record<string, string>;
  expiresAt?: Date;
  settledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentProcessMetrics {
  active: number;
  failed: number;
  expired: number;
  compensationRequired: number;
  outboxPending: number;
  outboxPublishing: number;
  outboxPublished: number;
  outboxFailed: number;
}

export interface PaymentWebhookReceipt {
  id: string;
  tenantId: string;
  providerReference: string;
  providerEventId: string;
  processId: string;
  status: PaymentWebhookStatus;
  failureReason?: string;
  payload: Record<string, unknown>;
  receivedAt: Date;
  createdAt: Date;
}

export interface DomainEventEnvelope<TPayload extends object = Record<string, unknown>> {
  event_id: string;
  event_type: string;
  event_version: number;
  occurred_at: string;
  tenant_id: string;
  aggregate: {
    type: string;
    id: string;
    version: number;
  };
  correlation_id: string;
  causation_id: string;
  idempotency_key?: string;
  payload: TPayload;
  metadata: {
    producer: 'settlements';
    data_classification: 'restricted';
    schema_uri: string;
  };
}

export interface PaymentSettlementCompletedPayload {
  settlement_id: string;
  payment_process_id: string;
  provider_reference: string;
  rail: PaymentRail;
  money: {
    amount: string;
    currency: 'MZN';
  };
  settled_at: string;
  reconciliation_status: 'MATCHED';
}

export type PaymentOutboxStatus = 'PENDING' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED';

export interface PaymentOutboxEvent {
  id: string;
  tenantId: string;
  processId: string;
  eventType: string;
  payload: DomainEventEnvelope<PaymentSettlementCompletedPayload>;
  status: PaymentOutboxStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: Date;
  lockedUntil?: Date;
  lockedBy?: string;
  publishedAt?: Date;
  failedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentProcessStore {
  findProcessByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<PaymentProcessStatus | undefined>;
  findProcessByProviderReference(tenantId: string, providerReference: string): Promise<PaymentProcessStatus | undefined>;
  createProcess(process: PaymentProcessStatus): Promise<PaymentProcessStatus>;
  updateProcess(
    processId: string,
    patch: {
      providerReference?: string;
      state?: PaymentProcessState;
      failureReason?: string;
      settledAt?: Date;
      updatedAt: Date;
      expectedState?: PaymentProcessState;
    },
  ): Promise<PaymentProcessStatus | undefined>;
  findWebhookReceipt(
    tenantId: string,
    providerReference: string,
    providerEventId: string,
  ): Promise<PaymentWebhookReceipt | undefined>;
  createWebhookReceipt(receipt: PaymentWebhookReceipt): Promise<boolean>;
  appendOutboxEvent(event: PaymentOutboxEvent): Promise<void>;
  claimOutboxEvents(input: { limit: number; now: Date; lockUntil: Date; lockedBy: string }): Promise<PaymentOutboxEvent[]>;
  markOutboxEventPublished(event: PaymentOutboxEvent, now: Date): Promise<void>;
  markOutboxEventFailed(event: PaymentOutboxEvent, error: Error, input: { now: Date; retryAt: Date }): Promise<void>;
  markOutboxEventPublishedById(id: string, lockedBy: string, now: Date): Promise<void>;
  markOutboxEventFailedById(id: string, lockedBy: string, error: Error, now: Date): Promise<void>;
  listReconciliationCandidates(input: { tenantId?: string; limit: number; now: Date }): Promise<PaymentProcessStatus[]>;
  expireProcesses(input: { tenantId?: string; now: Date; processIds?: string[] }): Promise<number>;
  metrics(input?: { tenantId?: string }): Promise<PaymentProcessMetrics>;
  close?(): Promise<void>;
}

export interface PaymentProcessManagerOptions {
  defaultTimeoutMs?: number;
  now?: () => Date;
  settlementOutboxEnabled?: boolean;
}

const ACTIVE_STATES: PaymentProcessState[] = ['PENDING', 'PROVIDER_PENDING'];
const DEFAULT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const SETTLEMENT_COMPLETED_EVENT = 'payments.settlement_completed';
const SUPPORTED_RAILS: PaymentRail[] = ['mpesa', 'emola', 'mkesh', 'bank_transfer'];
const PAYMENT_OUTBOX_MAX_ATTEMPTS = 3;
const DOMAIN_EVENT_SCHEMA_URI = 'contracts/domain-events/event-envelope.schema.json';

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalize(entry));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }

  return value;
}

function eventId(): string {
  return `evt_${randomUUID()}`;
}

function moneyFromMinor(amount: MoneyAmount): PaymentSettlementCompletedPayload['money'] {
  const sign = amount.valueMinor < 0 ? '-' : '';
  const absolute = Math.abs(amount.valueMinor);
  const units = Math.floor(absolute / 100);
  const cents = String(absolute % 100).padStart(2, '0');
  return {
    amount: `${sign}${units}.${cents}`,
    currency: amount.currency,
  };
}

function postgresPoolConfig(databaseUrl: string): PoolConfig {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get('schema');
  const searchPath = url.searchParams.get('search_path');
  if (!schema && !searchPath) {
    return { connectionString: databaseUrl };
  }

  url.searchParams.delete('schema');
  url.searchParams.delete('search_path');
  const configuredSearchPath = searchPath ?? `${schema},public`;
  const schemas = configuredSearchPath
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry)) {
        throw new Error(`invalid PostgreSQL schema name: ${entry}`);
      }
      return entry;
    });

  return {
    connectionString: url.toString(),
    options: `-c search_path=${schemas.join(',')}`,
  };
}

export function assertValidPaymentRequest(request: PaymentRequest): PaymentRequest {
  if (!request.tenantId.trim()) {
    throw new Error('tenantId is required');
  }

  if (!request.idempotencyKey.trim()) {
    throw new Error('idempotencyKey is required');
  }

  if (!SUPPORTED_RAILS.includes(request.rail)) {
    throw new Error(`unsupported rail: ${request.rail}`);
  }

  if (!Number.isInteger(request.amount.valueMinor) || request.amount.valueMinor <= 0) {
    throw new Error('amount.valueMinor must be a positive integer');
  }

  if (!request.payer.accountRef.trim()) {
    throw new Error('payer.accountRef is required');
  }

  if (!request.payee.accountRef.trim()) {
    throw new Error('payee.accountRef is required');
  }

  return request;
}

/**
 * Verifies an HMAC-SHA256 webhook signature over the raw HTTP body.
 * HTTP adapters must call {@link verifyAndRecordWebhook} rather than
 * {@link PaymentProcessManager.recordWebhook} directly.
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signature: string,
  secret: string,
): boolean {
  if (!secret || !signature) {
    return false;
  }

  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = signature.trim().toLowerCase().replace(/^sha256=/, '');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const providedBuffer = Buffer.from(provided, 'utf8');
  if (expectedBuffer.length !== providedBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, providedBuffer);
}

/**
 * Verifies the webhook signature then records the webhook. HTTP adapters
 * must use this entrypoint so unsigned provider callbacks cannot mutate state.
 */
export async function verifyAndRecordWebhook(
  manager: PaymentProcessManager,
  input: VerifyAndRecordWebhookInput,
): Promise<PaymentProcessStatus> {
  if (!verifyWebhookSignature(input.rawBody, input.signature, input.secret)) {
    throw new Error('webhook signature verification failed');
  }

  const { rawBody: _rawBody, signature: _signature, secret: _secret, ...recordInput } = input;
  return manager.recordWebhook(recordInput);
}

function resolveTenantScope(input: { tenantId?: string; allTenants?: boolean }): string | undefined {
  if (input.allTenants === true) {
    return undefined;
  }
  if (typeof input.tenantId !== 'string' || !input.tenantId.trim()) {
    throw new Error('tenantId is required unless allTenants is true');
  }
  return input.tenantId;
}

export class PaymentProcessManager {
  private readonly defaultTimeoutMs: number;
  private readonly now: () => Date;
  private readonly settlementOutboxEnabled: boolean;

  constructor(
    private readonly store: PaymentProcessStore,
    options: PaymentProcessManagerOptions = {},
  ) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.settlementOutboxEnabled = options.settlementOutboxEnabled === true;
  }

  async start(input: StartPaymentProcessInput): Promise<PaymentProcessStatus> {
    assertValidPaymentRequest(input);
    if (!input.correlationId.trim()) {
      throw new Error('correlationId is required');
    }

    const existing = await this.store.findProcessByIdempotencyKey(input.tenantId, input.idempotencyKey);
    if (existing) {
      this.assertSameStartInput(existing, input);
      return existing;
    }

    const now = this.now();
    const created = await this.store.createProcess({
      id: randomUUID(),
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      rail: input.rail,
      amount: input.amount,
      payer: input.payer,
      payee: input.payee,
      providerReference: input.providerReference,
      state: input.providerReference ? 'PROVIDER_PENDING' : 'PENDING',
      metadata: input.metadata ?? {},
      expiresAt: input.expiresAt ?? new Date(now.getTime() + this.defaultTimeoutMs),
      createdAt: now,
      updatedAt: now,
    });
    this.assertSameStartInput(created, input);
    return created;
  }

  async attachProviderReference(input: AttachProviderReferenceInput): Promise<PaymentProcessStatus> {
    if (!input.tenantId.trim()) {
      throw new Error('tenantId is required');
    }
    if (!input.idempotencyKey.trim()) {
      throw new Error('idempotencyKey is required');
    }
    if (!input.providerReference.trim()) {
      throw new Error('providerReference is required');
    }

    const process = await this.store.findProcessByIdempotencyKey(input.tenantId, input.idempotencyKey);
    if (!process) {
      throw new Error('payment process not found for idempotency key');
    }
    if (process.providerReference === input.providerReference) {
      return process;
    }
    if (process.providerReference && process.providerReference !== input.providerReference) {
      throw new Error('payment process already has a different providerReference');
    }
    if (!ACTIVE_STATES.includes(process.state)) {
      throw new Error(`cannot attach providerReference to ${process.state} process`);
    }

    const existingReference = await this.store.findProcessByProviderReference(input.tenantId, input.providerReference);
    if (existingReference && existingReference.id !== process.id) {
      throw new Error('providerReference is already attached to another payment process');
    }

    const updated = await this.store.updateProcess(process.id, {
      providerReference: input.providerReference,
      state: 'PROVIDER_PENDING',
      updatedAt: this.now(),
      expectedState: process.state,
    });
    return updated ?? this.attachProviderReference(input);
  }

  async recordWebhook(input: RecordPaymentWebhookInput): Promise<PaymentProcessStatus> {
    this.assertWebhookInput(input);

    const existingReceipt = await this.store.findWebhookReceipt(
      input.tenantId,
      input.providerReference,
      input.providerEventId,
    );
    if (existingReceipt) {
      const process = await this.store.findProcessByProviderReference(input.tenantId, input.providerReference);
      if (!process) {
        throw new Error('payment process not found for duplicate webhook');
      }
      return this.applyWebhookTransition(process, existingReceipt.status, existingReceipt.failureReason, this.now());
    }

    const process = await this.store.findProcessByProviderReference(input.tenantId, input.providerReference);
    if (!process) {
      throw new Error('payment process not found for provider reference');
    }

    const now = this.now();
    const receiptCreated = await this.store.createWebhookReceipt({
      id: randomUUID(),
      tenantId: input.tenantId,
      providerReference: input.providerReference,
      providerEventId: input.providerEventId,
      processId: process.id,
      status: input.status,
      failureReason: input.failureReason,
      payload: input.payload ?? {},
      receivedAt: input.receivedAt ?? now,
      createdAt: now,
    });
    if (!receiptCreated) {
      const storedReceipt = await this.store.findWebhookReceipt(
        input.tenantId,
        input.providerReference,
        input.providerEventId,
      );
      const storedProcess = await this.store.findProcessByProviderReference(input.tenantId, input.providerReference);
      if (!storedReceipt || !storedProcess) {
        throw new Error('payment process not found for duplicate webhook');
      }
      return this.applyWebhookTransition(
        storedProcess,
        storedReceipt.status,
        storedReceipt.failureReason,
        now,
      );
    }

    return this.applyWebhookTransition(process, input.status, input.failureReason, now);
  }

  async reconcile(input: TenantScopedReconcileInput = {}): Promise<{ checked: number; updated: number }> {
    const tenantId = resolveTenantScope(input);
    const now = this.now();
    const candidates = await this.store.listReconciliationCandidates({
      tenantId,
      limit: input.limit ?? 100,
      now,
    });
    const expired = await this.store.expireProcesses({
      tenantId,
      now,
      processIds: candidates.map((candidate) => candidate.id),
    });
    return { checked: candidates.length, updated: expired };
  }

  async expireOverdue(input: TenantScopedExpiryInput = {}): Promise<{ expired: number }> {
    const tenantId = resolveTenantScope(input);
    const expired = await this.store.expireProcesses({
      tenantId,
      now: input.now ?? this.now(),
    });
    return { expired };
  }

  metrics(input?: { tenantId?: string }): Promise<PaymentProcessMetrics> {
    return this.store.metrics(input);
  }

  claimOutboxEvents(input: { limit?: number; now?: Date; leaseMs?: number; lockedBy: string }): Promise<PaymentOutboxEvent[]> {
    const now = input.now ?? this.now();
    return this.store.claimOutboxEvents({
      limit: input.limit ?? 25,
      now,
      lockUntil: new Date(now.getTime() + (input.leaseMs ?? 30_000)),
      lockedBy: input.lockedBy,
    });
  }

  markOutboxEventPublished(event: PaymentOutboxEvent, now = this.now()): Promise<void> {
    return this.store.markOutboxEventPublished(event, now);
  }

  markOutboxEventFailed(event: PaymentOutboxEvent, error: Error, now = this.now()): Promise<void> {
    const retryDelayMs = Math.min(60_000, 1000 * 2 ** Math.max(event.attempts - 1, 0));
    return this.store.markOutboxEventFailed(event, error, {
      now,
      retryAt: new Date(now.getTime() + retryDelayMs),
    });
  }

  markOutboxEventPublishedById(id: string, lockedBy: string, now = this.now()): Promise<void> {
    if (!id.trim()) {
      throw new Error('outbox event id is required');
    }
    if (!lockedBy.trim()) {
      throw new Error('lockedBy is required');
    }
    return this.store.markOutboxEventPublishedById(id, lockedBy, now);
  }

  markOutboxEventFailedById(
    id: string,
    lockedBy: string,
    error: Error,
    now = this.now(),
  ): Promise<void> {
    if (!id.trim()) {
      throw new Error('outbox event id is required');
    }
    if (!lockedBy.trim()) {
      throw new Error('lockedBy is required');
    }
    return this.store.markOutboxEventFailedById(id, lockedBy, error, now);
  }

  private async applyWebhookTransition(
    process: PaymentProcessStatus,
    status: PaymentWebhookStatus,
    failureReason: string | undefined,
    now: Date,
  ): Promise<PaymentProcessStatus> {
    const transition = this.transition(process.state, status);
    const nextFailureReason = this.nextFailureReason(process, transition.state, status, failureReason);
    if (transition.state === process.state && nextFailureReason === process.failureReason) {
      await this.appendSettlementOutboxIfRequired(process, status, now);
      return process;
    }

    const updated = await this.store.updateProcess(process.id, {
      state: transition.state,
      failureReason: nextFailureReason,
      settledAt: transition.state === 'SETTLED' ? now : undefined,
      updatedAt: now,
      expectedState: process.state,
    });
    if (!updated) {
      const current = process.providerReference
        ? await this.store.findProcessByProviderReference(process.tenantId, process.providerReference)
        : await this.store.findProcessByIdempotencyKey(process.tenantId, process.idempotencyKey);
      if (!current) {
        throw new Error('payment process not found during webhook transition');
      }
      return this.applyWebhookTransition(current, status, failureReason, now);
    }

    await this.appendSettlementOutboxIfRequired(updated, status, now);

    return updated;
  }

  private transition(
    current: PaymentProcessState,
    status: PaymentWebhookStatus,
  ): { state: PaymentProcessState; failureReason?: string } {
    if (current === 'COMPENSATION_REQUIRED') {
      return { state: current };
    }

    if (status === 'pending') {
      return ACTIVE_STATES.includes(current) ? { state: 'PROVIDER_PENDING' } : { state: current };
    }

    if (status === 'succeeded') {
      if (current === 'FAILED' || current === 'EXPIRED') {
        return { state: 'COMPENSATION_REQUIRED' };
      }
      return current === 'SETTLED' ? { state: current } : { state: 'SETTLED' };
    }

    if (current === 'SETTLED') {
      return { state: 'COMPENSATION_REQUIRED' };
    }
    return current === 'FAILED' ? { state: current } : { state: 'FAILED' };
  }

  private nextFailureReason(
    process: PaymentProcessStatus,
    nextState: PaymentProcessState,
    status: PaymentWebhookStatus,
    failureReason: string | undefined,
  ): string | undefined {
    if (nextState === process.state) {
      if (status === 'failed' && process.state === 'FAILED') {
        return failureReason ?? process.failureReason;
      }
      return process.failureReason;
    }

    if (status === 'failed') {
      return failureReason ?? process.failureReason;
    }

    if (nextState === 'COMPENSATION_REQUIRED') {
      return failureReason ?? process.failureReason;
    }

    return process.failureReason;
  }

  private settlementOutboxEvent(process: PaymentProcessStatus, now: Date): PaymentOutboxEvent {
    if (!process.providerReference) {
      throw new Error('providerReference is required for settlement outbox event');
    }
    const occurredAt = (process.settledAt ?? now).toISOString();
    const payload: PaymentSettlementCompletedPayload = {
      settlement_id: process.id,
      payment_process_id: process.id,
      provider_reference: process.providerReference,
      rail: process.rail,
      money: moneyFromMinor(process.amount),
      settled_at: occurredAt,
      reconciliation_status: 'MATCHED',
    };
    return {
      id: randomUUID(),
      tenantId: process.tenantId,
      processId: process.id,
      eventType: SETTLEMENT_COMPLETED_EVENT,
      payload: {
        event_id: eventId(),
        event_type: SETTLEMENT_COMPLETED_EVENT,
        event_version: 1,
        occurred_at: occurredAt,
        tenant_id: process.tenantId,
        aggregate: {
          type: 'settlement',
          id: process.id,
          version: 1,
        },
        correlation_id: process.correlationId,
        causation_id: `${process.id}:settled`,
        idempotency_key: `${process.tenantId}:${process.id}:payments.settlement_completed:v1`,
        payload,
        metadata: {
          producer: 'settlements',
          data_classification: 'restricted',
          schema_uri: DOMAIN_EVENT_SCHEMA_URI,
        },
      },
      status: 'PENDING',
      attempts: 0,
      maxAttempts: PAYMENT_OUTBOX_MAX_ATTEMPTS,
      availableAt: now,
      createdAt: now,
      updatedAt: now,
    };
  }

  private async appendSettlementOutboxIfRequired(
    process: PaymentProcessStatus,
    status: PaymentWebhookStatus,
    now: Date,
  ): Promise<void> {
    if (process.state === 'SETTLED' && status === 'succeeded' && this.settlementOutboxEnabled) {
      await this.store.appendOutboxEvent(this.settlementOutboxEvent(process, now));
    }
  }

  private assertWebhookInput(input: RecordPaymentWebhookInput): void {
    if (!input.tenantId.trim()) {
      throw new Error('tenantId is required');
    }
    if (!input.providerReference.trim()) {
      throw new Error('providerReference is required');
    }
    if (!input.providerEventId.trim()) {
      throw new Error('providerEventId is required');
    }
    if (!['pending', 'succeeded', 'failed'].includes(input.status)) {
      throw new Error(`unsupported webhook status: ${input.status}`);
    }
  }

  private assertSameStartInput(existing: PaymentProcessStatus, input: StartPaymentProcessInput): void {
    if (input.providerReference && input.providerReference !== existing.providerReference) {
      throw new Error('idempotencyKey is already used for a different providerReference');
    }

    const comparable = {
      rail: input.rail,
      amount: input.amount,
      payer: input.payer,
      payee: input.payee,
      metadata: input.metadata ?? {},
    };
    const stored = {
      rail: existing.rail,
      amount: existing.amount,
      payer: existing.payer,
      payee: existing.payee,
      metadata: existing.metadata,
    };
    if (canonicalJson(stored) !== canonicalJson(comparable)) {
      throw new Error('idempotencyKey is already used for a different payment request');
    }
  }
}

export class MemoryPaymentProcessStore implements PaymentProcessStore {
  private readonly processes = new Map<string, PaymentProcessStatus>();
  private readonly idempotency = new Map<string, string>();
  private readonly providerReferences = new Map<string, string>();
  private readonly receipts = new Map<string, PaymentWebhookReceipt>();
  private readonly outbox = new Map<string, PaymentOutboxEvent>();

  async findProcessByIdempotencyKey(tenantId: string, idempotencyKey: string) {
    return this.getProcess(this.idempotency.get(this.key(tenantId, idempotencyKey)));
  }

  async findProcessByProviderReference(tenantId: string, providerReference: string) {
    return this.getProcess(this.providerReferences.get(this.key(tenantId, providerReference)));
  }

  async createProcess(process: PaymentProcessStatus) {
    const existing = await this.findProcessByIdempotencyKey(process.tenantId, process.idempotencyKey);
    if (existing) {
      return existing;
    }
    if (process.providerReference) {
      const existingReference = await this.findProcessByProviderReference(process.tenantId, process.providerReference);
      if (existingReference) {
        throw new Error('providerReference is already attached to another payment process');
      }
    }

    this.processes.set(process.id, this.cloneProcess(process));
    this.idempotency.set(this.key(process.tenantId, process.idempotencyKey), process.id);
    if (process.providerReference) {
      this.providerReferences.set(this.key(process.tenantId, process.providerReference), process.id);
    }
    return this.cloneProcess(process);
  }

  async updateProcess(
    processId: string,
    patch: {
      providerReference?: string;
      state?: PaymentProcessState;
      failureReason?: string;
      settledAt?: Date;
      updatedAt: Date;
      expectedState?: PaymentProcessState;
    },
  ) {
    const current = this.processes.get(processId);
    if (!current) {
      throw new Error(`payment process not found: ${processId}`);
    }
    if (patch.expectedState && current.state !== patch.expectedState) {
      return undefined;
    }
    if (patch.providerReference) {
      const existingReference = await this.findProcessByProviderReference(current.tenantId, patch.providerReference);
      if (existingReference && existingReference.id !== processId) {
        throw new Error('providerReference is already attached to another payment process');
      }
    }

    const updated = this.cloneProcess({
      ...current,
      providerReference: patch.providerReference ?? current.providerReference,
      state: patch.state ?? current.state,
      failureReason: patch.failureReason ?? current.failureReason,
      settledAt: patch.settledAt ?? current.settledAt,
      updatedAt: patch.updatedAt,
    });
    this.processes.set(processId, updated);
    if (updated.providerReference) {
      this.providerReferences.set(this.key(updated.tenantId, updated.providerReference), processId);
    }
    return this.cloneProcess(updated);
  }

  async findWebhookReceipt(tenantId: string, providerReference: string, providerEventId: string) {
    const receipt = this.receipts.get(this.receiptKey(tenantId, providerReference, providerEventId));
    return receipt ? this.cloneReceipt(receipt) : undefined;
  }

  async createWebhookReceipt(receipt: PaymentWebhookReceipt) {
    const key = this.receiptKey(receipt.tenantId, receipt.providerReference, receipt.providerEventId);
    if (this.receipts.has(key)) {
      return false;
    }
    this.receipts.set(key, this.cloneReceipt(receipt));
    return true;
  }

  async appendOutboxEvent(event: PaymentOutboxEvent) {
    if (
      [...this.outbox.values()].some(
        (stored) =>
          stored.tenantId === event.tenantId &&
          stored.processId === event.processId &&
          stored.eventType === event.eventType,
      )
    ) {
      return;
    }
    this.outbox.set(event.id, this.cloneOutbox(event));
  }

  async claimOutboxEvents(input: { limit: number; now: Date; lockUntil: Date; lockedBy: string }) {
    return [...this.outbox.values()]
      .filter((event) => this.canClaimOutbox(event, input.now))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .slice(0, input.limit)
      .map((event) => {
        const updated: PaymentOutboxEvent = {
          ...event,
          status: 'PUBLISHING',
          attempts: event.attempts + 1,
          lockedUntil: input.lockUntil,
          lockedBy: input.lockedBy,
          updatedAt: input.now,
        };
        this.outbox.set(event.id, this.cloneOutbox(updated));
        return this.cloneOutbox(updated);
      });
  }

  async markOutboxEventPublished(event: PaymentOutboxEvent, now: Date) {
    const current = this.outbox.get(event.id);
    if (!current || current.status !== 'PUBLISHING' || current.lockedBy !== event.lockedBy) {
      return;
    }
    this.outbox.set(event.id, this.cloneOutbox({
      ...current,
      status: 'PUBLISHED',
      lockedUntil: undefined,
      lockedBy: undefined,
      publishedAt: now,
      updatedAt: now,
    }));
  }

  async markOutboxEventFailed(event: PaymentOutboxEvent, error: Error, input: { now: Date; retryAt: Date }) {
    const current = this.outbox.get(event.id);
    if (!current || current.status !== 'PUBLISHING' || current.lockedBy !== event.lockedBy) {
      return;
    }
    const terminal = current.attempts >= current.maxAttempts;
    this.outbox.set(event.id, this.cloneOutbox({
      ...current,
      status: terminal ? 'FAILED' : 'PENDING',
      lockedUntil: undefined,
      lockedBy: undefined,
      failedAt: terminal ? input.now : undefined,
      lastError: error.message.slice(0, 2000),
      availableAt: terminal ? current.availableAt : input.retryAt,
      updatedAt: input.now,
    }));
  }

  async markOutboxEventPublishedById(id: string, lockedBy: string, now: Date) {
    const current = this.outbox.get(id);
    if (!current) {
      return;
    }
    return this.markOutboxEventPublished({ ...current, lockedBy }, now);
  }

  async markOutboxEventFailedById(id: string, lockedBy: string, error: Error, now: Date) {
    const current = this.outbox.get(id);
    if (!current || current.status !== 'PUBLISHING' || current.lockedBy !== lockedBy) {
      return;
    }
    const retryDelayMs = Math.min(60_000, 1000 * 2 ** Math.max(current.attempts - 1, 0));
    return this.markOutboxEventFailed(current, error, {
      now,
      retryAt: new Date(now.getTime() + retryDelayMs),
    });
  }

  async listReconciliationCandidates(input: { tenantId?: string; limit: number; now: Date }) {
    return [...this.processes.values()]
      .filter(
        (process) =>
          (!input.tenantId || process.tenantId === input.tenantId) &&
          ACTIVE_STATES.includes(process.state) &&
          Boolean(process.expiresAt && process.expiresAt.getTime() <= input.now.getTime()),
      )
      .sort((left, right) => {
        const leftExpiresAt = left.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
        const rightExpiresAt = right.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
        return leftExpiresAt - rightExpiresAt || left.createdAt.getTime() - right.createdAt.getTime();
      })
      .slice(0, input.limit)
      .map((process) => this.cloneProcess(process));
  }

  async expireProcesses(input: { tenantId?: string; now: Date; processIds?: string[] }) {
    let expired = 0;
    const processIds = input.processIds ? new Set(input.processIds) : undefined;
    for (const process of this.processes.values()) {
      if (input.tenantId && process.tenantId !== input.tenantId) {
        continue;
      }
      if (processIds && !processIds.has(process.id)) {
        continue;
      }
      if (process.expiresAt && process.expiresAt.getTime() <= input.now.getTime() && ACTIVE_STATES.includes(process.state)) {
        this.processes.set(process.id, { ...process, state: 'EXPIRED', updatedAt: input.now });
        expired += 1;
      }
    }
    return expired;
  }

  async metrics(input?: { tenantId?: string }) {
    const processes = [...this.processes.values()].filter((process) => !input?.tenantId || process.tenantId === input.tenantId);
    const outbox = [...this.outbox.values()].filter((event) => !input?.tenantId || event.tenantId === input.tenantId);
    return {
      active: processes.filter((process) => ACTIVE_STATES.includes(process.state)).length,
      failed: processes.filter((process) => process.state === 'FAILED').length,
      expired: processes.filter((process) => process.state === 'EXPIRED').length,
      compensationRequired: processes.filter((process) => process.state === 'COMPENSATION_REQUIRED').length,
      outboxPending: outbox.filter((event) => event.status === 'PENDING').length,
      outboxPublishing: outbox.filter((event) => event.status === 'PUBLISHING').length,
      outboxPublished: outbox.filter((event) => event.status === 'PUBLISHED').length,
      outboxFailed: outbox.filter((event) => event.status === 'FAILED').length,
    };
  }

  private getProcess(processId: string | undefined) {
    const process = processId ? this.processes.get(processId) : undefined;
    return process ? this.cloneProcess(process) : undefined;
  }

  private key(tenantId: string, value: string) {
    return `${tenantId}:${value}`;
  }

  private receiptKey(tenantId: string, providerReference: string, providerEventId: string) {
    return `${tenantId}:${providerReference}:${providerEventId}`;
  }

  private canClaimOutbox(event: PaymentOutboxEvent, now: Date): boolean {
    return (
      (event.status === 'PENDING' && event.availableAt.getTime() <= now.getTime()) ||
      (event.status === 'PUBLISHING' && Boolean(event.lockedUntil && event.lockedUntil.getTime() <= now.getTime()))
    );
  }

  private cloneProcess(process: PaymentProcessStatus): PaymentProcessStatus {
    return {
      ...process,
      amount: { ...process.amount },
      payer: { ...process.payer },
      payee: { ...process.payee },
      metadata: { ...process.metadata },
      expiresAt: process.expiresAt ? new Date(process.expiresAt) : undefined,
      settledAt: process.settledAt ? new Date(process.settledAt) : undefined,
      createdAt: new Date(process.createdAt),
      updatedAt: new Date(process.updatedAt),
    };
  }

  private cloneReceipt(receipt: PaymentWebhookReceipt): PaymentWebhookReceipt {
    return {
      ...receipt,
      failureReason: receipt.failureReason,
      payload: { ...receipt.payload },
      receivedAt: new Date(receipt.receivedAt),
      createdAt: new Date(receipt.createdAt),
    };
  }

  private cloneOutbox(event: PaymentOutboxEvent): PaymentOutboxEvent {
    return {
      ...event,
      payload: structuredClone(event.payload),
      availableAt: new Date(event.availableAt),
      lockedUntil: event.lockedUntil ? new Date(event.lockedUntil) : undefined,
      publishedAt: event.publishedAt ? new Date(event.publishedAt) : undefined,
      failedAt: event.failedAt ? new Date(event.failedAt) : undefined,
      createdAt: new Date(event.createdAt),
      updatedAt: new Date(event.updatedAt),
    };
  }
}

export class PostgresPaymentProcessStore implements PaymentProcessStore {
  private readonly pool: Pool;

  constructor(databaseUrl: string | Pool) {
    this.pool = typeof databaseUrl === 'string' ? new Pool(postgresPoolConfig(databaseUrl)) : databaseUrl;
  }

  async findProcessByIdempotencyKey(tenantId: string, idempotencyKey: string) {
    const result = await this.pool.query(
      'SELECT * FROM "payment_processes" WHERE "tenantId" = $1 AND "idempotencyKey" = $2 LIMIT 1',
      [tenantId, idempotencyKey],
    );
    return result.rows[0] ? this.processFromRow(result.rows[0]) : undefined;
  }

  async findProcessByProviderReference(tenantId: string, providerReference: string) {
    const result = await this.pool.query(
      'SELECT * FROM "payment_processes" WHERE "tenantId" = $1 AND "providerReference" = $2 LIMIT 1',
      [tenantId, providerReference],
    );
    return result.rows[0] ? this.processFromRow(result.rows[0]) : undefined;
  }

  async createProcess(process: PaymentProcessStatus) {
    const result = await this.pool.query(
      `INSERT INTO "payment_processes" (
        "id", "tenantId", "idempotencyKey", "correlationId", "rail", "amount", "payer", "payee",
        "providerReference", "state", "failureReason", "metadata", "expiresAt", "settledAt", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $11, $12::jsonb, $13, $14, $15, $16)
      ON CONFLICT ("tenantId", "idempotencyKey") DO NOTHING
      RETURNING *`,
      [
        process.id,
        process.tenantId,
        process.idempotencyKey,
        process.correlationId,
        process.rail,
        JSON.stringify(process.amount),
        JSON.stringify(process.payer),
        JSON.stringify(process.payee),
        process.providerReference ?? null,
        process.state,
        process.failureReason ?? null,
        JSON.stringify(process.metadata),
        process.expiresAt ?? null,
        process.settledAt ?? null,
        process.createdAt,
        process.updatedAt,
      ],
    );
    if (result.rows[0]) {
      return this.processFromRow(result.rows[0]);
    }
    const existing = await this.findProcessByIdempotencyKey(process.tenantId, process.idempotencyKey);
    if (!existing) {
      throw new Error('payment process insert conflict could not be resolved');
    }
    return existing;
  }

  async updateProcess(
    processId: string,
    patch: {
      providerReference?: string;
      state?: PaymentProcessState;
      failureReason?: string;
      settledAt?: Date;
      updatedAt: Date;
      expectedState?: PaymentProcessState;
    },
  ) {
    const result = await this.pool.query(
      `UPDATE "payment_processes"
      SET "providerReference" = COALESCE($2, "providerReference"),
          "state" = COALESCE($3, "state"),
          "failureReason" = COALESCE($4, "failureReason"),
          "settledAt" = COALESCE($5, "settledAt"),
          "updatedAt" = $6
      WHERE "id" = $1
        AND ($7::text IS NULL OR "state" = $7)
      RETURNING *`,
      [
        processId,
        patch.providerReference ?? null,
        patch.state ?? null,
        patch.failureReason ?? null,
        patch.settledAt ?? null,
        patch.updatedAt,
        patch.expectedState ?? null,
      ],
    );
    if (!result.rows[0]) {
      if (patch.expectedState) {
        return undefined;
      }
      throw new Error(`payment process not found: ${processId}`);
    }
    return this.processFromRow(result.rows[0]);
  }

  async findWebhookReceipt(tenantId: string, providerReference: string, providerEventId: string) {
    const result = await this.pool.query(
      `SELECT * FROM "payment_webhook_receipts"
      WHERE "tenantId" = $1 AND "providerReference" = $2 AND "providerEventId" = $3
      LIMIT 1`,
      [tenantId, providerReference, providerEventId],
    );
    return result.rows[0] ? this.receiptFromRow(result.rows[0]) : undefined;
  }

  async createWebhookReceipt(receipt: PaymentWebhookReceipt) {
    const result = await this.pool.query(
      `INSERT INTO "payment_webhook_receipts" (
        "id", "tenantId", "providerReference", "providerEventId", "processId", "status", "failureReason", "payload", "receivedAt", "createdAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
      ON CONFLICT ("tenantId", "providerReference", "providerEventId") DO NOTHING`,
      [
        receipt.id,
        receipt.tenantId,
        receipt.providerReference,
        receipt.providerEventId,
        receipt.processId,
        receipt.status,
        receipt.failureReason ?? null,
        JSON.stringify(receipt.payload),
        receipt.receivedAt,
        receipt.createdAt,
      ],
    );
    return Number(result.rowCount || 0) > 0;
  }

  async appendOutboxEvent(event: PaymentOutboxEvent) {
    await this.pool.query(
      `INSERT INTO "payment_outbox_events" (
        "id", "tenantId", "processId", "eventType", "payload", "status", "attempts", "maxAttempts",
        "availableAt", "lockedUntil", "lockedBy", "publishedAt", "failedAt", "lastError", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      ON CONFLICT ("tenantId", "processId", "eventType") DO NOTHING`,
      [
        event.id,
        event.tenantId,
        event.processId,
        event.eventType,
        JSON.stringify(event.payload),
        event.status,
        event.attempts,
        event.maxAttempts,
        event.availableAt,
        event.lockedUntil ?? null,
        event.lockedBy ?? null,
        event.publishedAt ?? null,
        event.failedAt ?? null,
        event.lastError ?? null,
        event.createdAt,
        event.updatedAt,
      ],
    );
  }

  async claimOutboxEvents(input: { limit: number; now: Date; lockUntil: Date; lockedBy: string }) {
    const result = await this.pool.query(
      `UPDATE "payment_outbox_events"
      SET
        "status" = 'PUBLISHING',
        "attempts" = "attempts" + 1,
        "lockedUntil" = $2,
        "lockedBy" = $3,
        "updatedAt" = $1
      WHERE "id" IN (
        SELECT "id"
        FROM "payment_outbox_events"
        WHERE (
          ("status" = 'PENDING' AND "availableAt" <= $1)
          OR ("status" = 'PUBLISHING' AND "lockedUntil" <= $1)
        )
        ORDER BY "createdAt" ASC
        LIMIT $4
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`,
      [input.now, input.lockUntil, input.lockedBy, input.limit],
    );
    return result.rows.map((row) => this.outboxFromRow(row));
  }

  async markOutboxEventPublished(event: PaymentOutboxEvent, now: Date) {
    await this.markOutboxEventPublishedById(event.id, event.lockedBy ?? '', now);
  }

  async markOutboxEventFailed(event: PaymentOutboxEvent, error: Error, input: { now: Date; retryAt: Date }) {
    const terminal = event.attempts >= event.maxAttempts;
    await this.pool.query(
      `UPDATE "payment_outbox_events"
      SET "status" = $2,
          "availableAt" = $3,
          "failedAt" = $4,
          "lastError" = $5,
          "lockedUntil" = NULL,
          "lockedBy" = NULL,
          "updatedAt" = $6
      WHERE "id" = $1
        AND "status" = 'PUBLISHING'
        AND "lockedBy" = $7`,
      [
        event.id,
        terminal ? 'FAILED' : 'PENDING',
        terminal ? event.availableAt : input.retryAt,
        terminal ? input.now : null,
        error.message.slice(0, 2000),
        input.now,
        event.lockedBy ?? null,
      ],
    );
  }

  async markOutboxEventPublishedById(id: string, lockedBy: string, now: Date) {
    await this.pool.query(
      `UPDATE "payment_outbox_events"
      SET "status" = 'PUBLISHED',
          "publishedAt" = $2,
          "lockedUntil" = NULL,
          "lockedBy" = NULL,
          "updatedAt" = $2
      WHERE "id" = $1
        AND "status" = 'PUBLISHING'
        AND "lockedBy" = $3`,
      [id, now, lockedBy],
    );
  }

  async markOutboxEventFailedById(id: string, lockedBy: string, error: Error, now: Date) {
    const result = await this.pool.query(
      `SELECT * FROM "payment_outbox_events"
      WHERE "id" = $1
        AND "status" = 'PUBLISHING'
        AND "lockedBy" = $2
      LIMIT 1`,
      [id, lockedBy],
    );
    if (!result.rows[0]) {
      return;
    }
    const event = this.outboxFromRow(result.rows[0]);
    const retryDelayMs = Math.min(60_000, 1000 * 2 ** Math.max(event.attempts - 1, 0));
    await this.markOutboxEventFailed(event, error, {
      now,
      retryAt: new Date(now.getTime() + retryDelayMs),
    });
  }

  async listReconciliationCandidates(input: { tenantId?: string; limit: number; now: Date }) {
    const client = await this.pool.connect();
    try {
      const result = await this.queryCandidates(client, input);
      return result.map((row) => this.processFromRow(row));
    } finally {
      client.release();
    }
  }

  async expireProcesses(input: { tenantId?: string; now: Date; processIds?: string[] }) {
    if (input.processIds && input.processIds.length === 0) {
      return 0;
    }
    const result = await this.pool.query(
      `UPDATE "payment_processes"
      SET "state" = 'EXPIRED', "updatedAt" = $1
      WHERE "state" = ANY($2::text[])
        AND "expiresAt" IS NOT NULL
        AND "expiresAt" <= $1
        AND ($3::text IS NULL OR "tenantId" = $3)
        AND ($4::text[] IS NULL OR "id" = ANY($4::text[]))`,
      [input.now, ACTIVE_STATES, input.tenantId ?? null, input.processIds ?? null],
    );
    return Number(result.rowCount || 0);
  }

  async metrics(input?: { tenantId?: string }) {
    const result = await this.pool.query(
      `SELECT
        COUNT(*) FILTER (WHERE "state" = ANY($1::text[]))::int AS "active",
        COUNT(*) FILTER (WHERE "state" = 'FAILED')::int AS "failed",
        COUNT(*) FILTER (WHERE "state" = 'EXPIRED')::int AS "expired",
        COUNT(*) FILTER (WHERE "state" = 'COMPENSATION_REQUIRED')::int AS "compensationRequired",
        (
          SELECT COUNT(*)::int
          FROM "payment_outbox_events"
          WHERE "status" = 'PENDING' AND ($2::text IS NULL OR "tenantId" = $2)
        ) AS "outboxPending",
        (
          SELECT COUNT(*)::int
          FROM "payment_outbox_events"
          WHERE "status" = 'PUBLISHING' AND ($2::text IS NULL OR "tenantId" = $2)
        ) AS "outboxPublishing",
        (
          SELECT COUNT(*)::int
          FROM "payment_outbox_events"
          WHERE "status" = 'PUBLISHED' AND ($2::text IS NULL OR "tenantId" = $2)
        ) AS "outboxPublished",
        (
          SELECT COUNT(*)::int
          FROM "payment_outbox_events"
          WHERE "status" = 'FAILED' AND ($2::text IS NULL OR "tenantId" = $2)
        ) AS "outboxFailed"
      FROM "payment_processes"
      WHERE ($2::text IS NULL OR "tenantId" = $2)`,
      [ACTIVE_STATES, input?.tenantId ?? null],
    );
    const row = result.rows[0] ?? {};
    return {
      active: Number(row.active || 0),
      failed: Number(row.failed || 0),
      expired: Number(row.expired || 0),
      compensationRequired: Number(row.compensationRequired || 0),
      outboxPending: Number(row.outboxPending || 0),
      outboxPublishing: Number(row.outboxPublishing || 0),
      outboxPublished: Number(row.outboxPublished || 0),
      outboxFailed: Number(row.outboxFailed || 0),
    };
  }

  async close() {
    await this.pool.end();
  }

  private async queryCandidates(
    client: PoolClient,
    input: { tenantId?: string; limit: number; now: Date },
  ): Promise<Record<string, unknown>[]> {
    const result = await client.query(
      `SELECT * FROM "payment_processes"
      WHERE "state" = ANY($1::text[])
        AND "expiresAt" IS NOT NULL
        AND "expiresAt" <= $4
        AND ($2::text IS NULL OR "tenantId" = $2)
      ORDER BY "expiresAt" ASC, "createdAt" ASC
      LIMIT $3`,
      [ACTIVE_STATES, input.tenantId ?? null, input.limit, input.now],
    );
    return result.rows;
  }

  private processFromRow(row: any): PaymentProcessStatus {
    return {
      id: row.id,
      tenantId: row.tenantId,
      idempotencyKey: row.idempotencyKey,
      correlationId: row.correlationId,
      rail: row.rail,
      amount: row.amount,
      payer: row.payer,
      payee: row.payee,
      providerReference: row.providerReference ?? undefined,
      state: row.state,
      failureReason: row.failureReason ?? undefined,
      metadata: row.metadata ?? {},
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
      settledAt: row.settledAt ? new Date(row.settledAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private receiptFromRow(row: any): PaymentWebhookReceipt {
    return {
      id: row.id,
      tenantId: row.tenantId,
      providerReference: row.providerReference,
      providerEventId: row.providerEventId,
      processId: row.processId,
      status: row.status,
      failureReason: row.failureReason ?? undefined,
      payload: row.payload ?? {},
      receivedAt: new Date(row.receivedAt),
      createdAt: new Date(row.createdAt),
    };
  }

  private outboxFromRow(row: any): PaymentOutboxEvent {
    return {
      id: row.id,
      tenantId: row.tenantId,
      processId: row.processId,
      eventType: row.eventType,
      payload: row.payload,
      status: row.status,
      attempts: Number(row.attempts || 0),
      maxAttempts: Number(row.maxAttempts || PAYMENT_OUTBOX_MAX_ATTEMPTS),
      availableAt: new Date(row.availableAt),
      lockedUntil: row.lockedUntil ? new Date(row.lockedUntil) : undefined,
      lockedBy: row.lockedBy ?? undefined,
      publishedAt: row.publishedAt ? new Date(row.publishedAt) : undefined,
      failedAt: row.failedAt ? new Date(row.failedAt) : undefined,
      lastError: row.lastError ?? undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

export function createPaymentProcessManager(input: {
  databaseUrl?: string;
  store?: PaymentProcessStore;
  options?: PaymentProcessManagerOptions;
} = {}): PaymentProcessManager {
  if (input.store) {
    return new PaymentProcessManager(input.store, input.options);
  }
  const databaseUrl = input.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for payment process runtime');
  }
  return new PaymentProcessManager(new PostgresPaymentProcessStore(databaseUrl), input.options);
}
