import { randomUUID } from 'node:crypto';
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

export interface PaymentOutboxEvent {
  id: string;
  tenantId: string;
  processId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'PUBLISHED';
  availableAt: Date;
  publishedAt?: Date;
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

  async reconcile(input: { tenantId?: string; limit?: number } = {}): Promise<{ checked: number; updated: number }> {
    const now = this.now();
    const candidates = await this.store.listReconciliationCandidates({
      tenantId: input.tenantId,
      limit: input.limit ?? 100,
      now,
    });
    const expired = await this.store.expireProcesses({
      tenantId: input.tenantId,
      now,
      processIds: candidates.map((candidate) => candidate.id),
    });
    return { checked: candidates.length, updated: expired };
  }

  async expireOverdue(input: { tenantId?: string; now?: Date } = {}): Promise<{ expired: number }> {
    const expired = await this.store.expireProcesses({
      tenantId: input.tenantId,
      now: input.now ?? this.now(),
    });
    return { expired };
  }

  metrics(input?: { tenantId?: string }): Promise<PaymentProcessMetrics> {
    return this.store.metrics(input);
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
    return {
      id: randomUUID(),
      tenantId: process.tenantId,
      processId: process.id,
      eventType: SETTLEMENT_COMPLETED_EVENT,
      payload: {
        tenant_id: process.tenantId,
        process_id: process.id,
        provider_reference: process.providerReference,
        rail: process.rail,
        amount: process.amount,
        correlation_id: process.correlationId,
      },
      status: 'PENDING',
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
      payload: { ...event.payload },
      availableAt: new Date(event.availableAt),
      publishedAt: event.publishedAt ? new Date(event.publishedAt) : undefined,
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
        "id", "tenantId", "processId", "eventType", "payload", "status", "availableAt", "publishedAt", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
      ON CONFLICT ("tenantId", "processId", "eventType") DO NOTHING`,
      [
        event.id,
        event.tenantId,
        event.processId,
        event.eventType,
        JSON.stringify(event.payload),
        event.status,
        event.availableAt,
        event.publishedAt ?? null,
        event.createdAt,
        event.updatedAt,
      ],
    );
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
        ) AS "outboxPending"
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
