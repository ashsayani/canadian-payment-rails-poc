import { createHash } from "node:crypto";
import {
  AccountNotFoundError,
  DomainError,
  IdempotencyKeyInProgressError,
  IdempotencyKeyRequiredError,
  IdempotencyKeyReusedError,
  RailReferencePersistError,
  RailSubmitFailedError,
  CancelNotSupportedForRailError,
  TransferNotFoundError,
  TransferNotPendingError,
  ValidationFailedError,
} from "../domain/errors";
import { isPendingTransferStatus, isTerminalTransferStatus } from "../domain/transfer-state";
import {
  SYSTEM_ACCOUNT_IDS,
  buildBookTransfer,
  buildPendingIn,
  buildPendingInRelease,
  buildPendingOutHold,
  buildPendingOutHoldRelease,
} from "../domain/ledger";
import {
  canonicalizeJson,
  parseCreateTransferRequest,
  type BookTransferRequest,
  type CreateTransferRequest,
  type EftTransferRequest,
  type InteracTransferRequest,
} from "../domain/transfer-request";
import type {
  AccountRepository,
  IdempotencyRecord,
  IdempotencyRepository,
  LedgerRepository,
  RailGateway,
  TransferPostingRepository,
  TransferRecord,
  TransferRepository,
} from "./ports";

const IDEMPOTENCY_WAIT_MS = 2_000;
const IDEMPOTENCY_POLL_MS = 25;
const IDEMPOTENCY_LEASE_RENEW_MS = 10_000;

export interface TransferCommandResult {
  httpStatus: number;
  body: Record<string, unknown>;
  replayed: boolean;
}

export interface TransferServiceDeps {
  accounts: AccountRepository;
  ledger: LedgerRepository;
  transfers: TransferRepository;
  posting: TransferPostingRepository;
  idempotency: IdempotencyRepository;
  rails: RailGateway;
  now?: () => Date;
  newTransferId?: () => string;
  reconcileWebhooks?: (transferId: string, railReference: string) => Promise<void>;
}

function hashRequest(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalizeJson(body)), "utf8").digest("hex");
}

function transferIdForKey(key: string): string {
  return `tr_${createHash("sha256").update(key, "utf8").digest("hex")}`;
}

function serializeTransfer(transfer: TransferRecord): Record<string, unknown> {
  const body: Record<string, unknown> = {
    id: transfer.id,
    rail: transfer.rail,
    direction: transfer.direction,
    amountCents: transfer.amountCents,
    currency: transfer.currency,
    sourceAccountId: transfer.sourceAccountId,
    status: transfer.status,
    createdAt: transfer.createdAt.toISOString(),
  };
  if (transfer.destinationAccountId) {
    body.destinationAccountId = transfer.destinationAccountId;
  }
  if (transfer.cpaTransactionCode) {
    body.cpaTransactionCode = transfer.cpaTransactionCode;
  }
  if (transfer.railReference) {
    body.railReference = transfer.railReference;
  }
  if (transfer.interacDeliveryMode) {
    body.deliveryMode = transfer.interacDeliveryMode;
  }
  if (transfer.rail === "interac") {
    const counterparty: Record<string, unknown> = {};
    if (transfer.counterpartyName) {
      counterparty.name = transfer.counterpartyName;
    }
    if (transfer.counterpartyEmail) {
      counterparty.email = transfer.counterpartyEmail;
    }
    if (transfer.counterpartyPhone) {
      counterparty.mobile = transfer.counterpartyPhone;
    }
    body.counterparty = counterparty;
  } else if (transfer.counterpartyName || transfer.counterpartyRouting || transfer.counterpartyAccount) {
    body.counterparty = {
      name: transfer.counterpartyName,
      routingNumber: transfer.counterpartyRouting,
      accountNumber: transfer.counterpartyAccount,
    };
  }
  return body;
}

function errorBody(error: DomainError): Record<string, unknown> {
  return { error: { code: error.code, message: error.message } };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class TransferService {
  constructor(private readonly deps: TransferServiceDeps) {}

  async create(input: { rawBody: string; idempotencyKey: string | null }): Promise<TransferCommandResult> {
    const key = input.idempotencyKey?.trim() ?? "";
    if (!key) {
      throw new IdempotencyKeyRequiredError();
    }
    if (key.length > 180) {
      throw new ValidationFailedError("Idempotency-Key must be 1-180 characters");
    }

    const existing = await this.deps.idempotency.get(key);
    if (existing) {
      return this.replayExisting(key, existing, input.rawBody);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.rawBody) as unknown;
    } catch {
      throw new ValidationFailedError("request body must be valid JSON");
    }

    const request = parseCreateTransferRequest(parsedJson);
    const requestHash = hashRequest(request);
    const reserved = await this.deps.idempotency.tryReserve(key, requestHash, this.now());

    if (reserved) {
      return this.replayOrWait(key, requestHash, reserved, request);
    }

    if (!(await this.deps.idempotency.tryAcquire(key))) {
      return this.replayOrWait(
        key,
        requestHash,
        { requestHash, state: "in_progress", responseStatus: null, responseBody: null },
        request,
      );
    }

    const heartbeat = this.startLeaseHeartbeat(key);
    try {
      let result: TransferCommandResult;
      try {
        result = await this.execute(request, key);
      } catch (error) {
        if (error instanceof RailReferencePersistError) {
          throw error;
        }
        const mapped = this.mapError(error);
        await this.deps.idempotency.complete(key, {
          transferId: null,
          responseStatus: mapped.httpStatus,
          responseBody: JSON.stringify(mapped.body),
        });
        return mapped;
      }

      try {
        await this.completeKey(key, result);
      } catch {
        throw new RailReferencePersistError("failed to store Idempotency-Key response");
      }
      return result;
    } finally {
      await heartbeat.stop();
      await this.deps.idempotency.release(key);
    }
  }

  private async replayExisting(
    key: string,
    existing: IdempotencyRecord,
    rawBody: string,
  ): Promise<TransferCommandResult> {
    let request: CreateTransferRequest;
    let requestHash: string;
    try {
      const parsedJson = JSON.parse(rawBody) as unknown;
      request = parseCreateTransferRequest(parsedJson);
      requestHash = hashRequest(request);
    } catch {
      throw new IdempotencyKeyReusedError();
    }
    return this.replayOrWait(key, requestHash, existing, request);
  }

  private async replayOrWait(
    key: string,
    requestHash: string,
    existing: { requestHash: string; state: string; responseStatus: number | null; responseBody: string | null },
    request: CreateTransferRequest,
  ): Promise<TransferCommandResult> {
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyKeyReusedError();
    }
    if (existing.state === "completed" && existing.responseStatus !== null && existing.responseBody) {
      return {
        httpStatus: existing.responseStatus,
        body: JSON.parse(existing.responseBody) as Record<string, unknown>,
        replayed: true,
      };
    }

    const deadline = Date.now() + IDEMPOTENCY_WAIT_MS;
    while (Date.now() < deadline) {
      await sleep(IDEMPOTENCY_POLL_MS);
      const current = await this.deps.idempotency.get(key);
      if (!current) {
        break;
      }
      if (current.requestHash !== requestHash) {
        throw new IdempotencyKeyReusedError();
      }
      if (current.state === "completed" && current.responseStatus !== null && current.responseBody) {
        return {
          httpStatus: current.responseStatus,
          body: JSON.parse(current.responseBody) as Record<string, unknown>,
          replayed: true,
        };
      }
    }

    if (!(await this.deps.idempotency.tryAcquire(key))) {
      throw new IdempotencyKeyInProgressError();
    }

    const heartbeat = this.startLeaseHeartbeat(key);
    try {
      const current = await this.deps.idempotency.get(key);
      if (!current) {
        throw new IdempotencyKeyInProgressError();
      }
      if (current.requestHash !== requestHash) {
        throw new IdempotencyKeyReusedError();
      }
      if (current.state === "completed" && current.responseStatus !== null && current.responseBody) {
        return {
          httpStatus: current.responseStatus,
          body: JSON.parse(current.responseBody) as Record<string, unknown>,
          replayed: true,
        };
      }

      const recovered = await this.recoverInProgress(key, request);
      if (recovered) {
        return recovered;
      }
    } finally {
      await heartbeat.stop();
      await this.deps.idempotency.release(key);
    }

    throw new IdempotencyKeyInProgressError();
  }

  private async execute(request: CreateTransferRequest, idempotencyKey: string): Promise<TransferCommandResult> {
    if (request.rail === "eft") {
      return this.createEft(request, idempotencyKey);
    }
    if (request.rail === "book") {
      return this.createBook(request, idempotencyKey);
    }
    return this.createInterac(request, idempotencyKey);
  }

  async cancel(transferId: string): Promise<TransferCommandResult> {
    const existing = await this.deps.transfers.getById(transferId);
    if (!existing) {
      throw new TransferNotFoundError(transferId);
    }
    if (existing.rail !== "interac") {
      throw new CancelNotSupportedForRailError(existing.rail);
    }

    try {
      const cancelled = await this.deps.posting.cancelLockedTransfer({
        transferId,
        lockAccountIds: [existing.sourceAccountId],
        cancelledAt: this.now(),
        ledgerDraft: buildPendingOutHoldRelease({
          customerAccountId: existing.sourceAccountId,
          clearingAccountId: SYSTEM_ACCOUNT_IDS.interacClearing,
          amountCents: existing.amountCents,
          transferId: existing.id,
          description: `Release Interac credit hold ${existing.id}`,
        }),
      });

      await this.deps.rails.dropScheduledEvents(cancelled.id);
      await this.deps.rails.cancel({
        transferId: cancelled.id,
        railReference: cancelled.railReference,
      });

      return { httpStatus: 200, body: serializeTransfer(cancelled), replayed: false };
    } catch (error) {
      if (error instanceof TransferNotPendingError) {
        const current = await this.deps.transfers.getById(transferId);
        if (current?.status === "cancelled") {
          await this.deps.rails.dropScheduledEvents(current.id);
          await this.deps.rails.cancel({
            transferId: current.id,
            railReference: current.railReference,
          });
        }
      }
      throw error;
    }
  }

  async applyOutcome(input: {
    transferId: string;
    outcome: string;
  }): Promise<{ applied: boolean; transfer: TransferRecord }> {
    void input.outcome;
    const existing = await this.deps.transfers.getById(input.transferId);
    if (!existing) {
      throw new TransferNotFoundError(input.transferId);
    }

    const locked = await this.deps.posting.lockTransferForOutcome({
      transferId: existing.id,
      lockAccountIds: [existing.sourceAccountId],
    });

    // Settlement, returns, and Interac outcomes arrive only as signed webhooks.
    // applyOutcome keeps the terminal-state no-op guard and never posts ledger
    // entries for a pending transfer.
    if (!isPendingTransferStatus(locked.status) || isTerminalTransferStatus(locked.status)) {
      if (locked.status === "cancelled") {
        await this.deps.rails.dropScheduledEvents(locked.id);
        await this.deps.rails.cancel({
          transferId: locked.id,
          railReference: locked.railReference,
        });
      }
      return { applied: false, transfer: locked };
    }

    return { applied: false, transfer: locked };
  }

  private async createEft(request: EftTransferRequest, idempotencyKey: string): Promise<TransferCommandResult> {
    const source = await this.requireCustomerAccount(request.sourceAccountId);

    const createdAt = this.now();
    const transfer: TransferRecord = {
      id: this.newTransferId(idempotencyKey),
      rail: "eft",
      direction: request.direction,
      amountCents: request.amountCents,
      currency: "CAD",
      sourceAccountId: source.id,
      destinationAccountId: null,
      counterpartyName: request.counterparty.name,
      counterpartyRouting: request.counterparty.routingNumber,
      counterpartyAccount: request.counterparty.accountNumber,
      counterpartyEmail: null,
      counterpartyPhone: null,
      cpaTransactionCode: request.cpaTransactionCode,
      interacDeliveryMode: null,
      status: "pending",
      returnCode: null,
      railReference: null,
      failureReason: null,
      createdAt,
      updatedAt: createdAt,
    };

    const ledgerDraft =
      request.direction === "credit"
        ? buildPendingOutHold({
            customerAccountId: source.id,
            clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
            amountCents: request.amountCents,
            transferId: transfer.id,
            description: `EFT credit hold ${transfer.id}`,
          })
        : buildPendingIn({
            customerAccountId: source.id,
            clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
            amountCents: request.amountCents,
            transferId: transfer.id,
            description: `EFT debit pending in ${transfer.id}`,
          });

    await this.deps.posting.postLockedTransfer({
      lockAccountIds: [source.id],
      fundsCheck:
        request.direction === "credit"
          ? { accountId: source.id, amountCents: request.amountCents }
          : undefined,
      transfer,
      ledgerDraft,
      idempotencyKey,
    });

    try {
      const submitted = await this.deps.rails.submit(
        {
          id: transfer.id,
          rail: "eft",
          direction: transfer.direction,
          amountCents: transfer.amountCents,
          currency: "CAD",
        },
        idempotencyKey,
      );
      const updated = await this.persistRailReference(transfer, submitted.railReference);
      return { httpStatus: 201, body: serializeTransfer(updated), replayed: false };
    } catch (error) {
      if (error instanceof RailReferencePersistError) {
        throw error;
      }
      const released = await this.releaseFailedEft(transfer, error);
      if (!released) {
        const current = await this.deps.transfers.getById(transfer.id);
        if (current?.railReference) {
          return { httpStatus: 201, body: serializeTransfer(current), replayed: false };
        }
      }
      throw new RailSubmitFailedError();
    }
  }

  private async createInterac(
    request: InteracTransferRequest,
    idempotencyKey: string,
  ): Promise<TransferCommandResult> {
    const source = await this.requireCustomerAccount(request.sourceAccountId);

    const createdAt = this.now();
    const transfer: TransferRecord = {
      id: this.newTransferId(idempotencyKey),
      rail: "interac",
      direction: "credit",
      amountCents: request.amountCents,
      currency: "CAD",
      sourceAccountId: source.id,
      destinationAccountId: null,
      counterpartyName: request.counterparty.name,
      counterpartyRouting: null,
      counterpartyAccount: null,
      counterpartyEmail: request.counterparty.email ?? null,
      counterpartyPhone: request.counterparty.mobile ?? null,
      cpaTransactionCode: null,
      interacDeliveryMode: request.deliveryMode,
      status: "pending",
      returnCode: null,
      railReference: null,
      failureReason: null,
      createdAt,
      updatedAt: createdAt,
    };

    await this.deps.posting.postLockedTransfer({
      lockAccountIds: [source.id],
      fundsCheck: { accountId: source.id, amountCents: request.amountCents },
      transfer,
      ledgerDraft: buildPendingOutHold({
        customerAccountId: source.id,
        clearingAccountId: SYSTEM_ACCOUNT_IDS.interacClearing,
        amountCents: request.amountCents,
        transferId: transfer.id,
        description: `Interac credit hold ${transfer.id}`,
      }),
      idempotencyKey,
    });
    let submitted;
    try {
      submitted = await this.deps.rails.submit(
        {
          id: transfer.id,
          rail: "interac",
          direction: "credit",
          amountCents: transfer.amountCents,
          currency: "CAD",
          deliveryMode: request.deliveryMode,
        },
        idempotencyKey,
      );
    } catch (error) {
      const released = await this.releaseFailedInterac(transfer, error);
      if (!released) {
        const current = await this.deps.transfers.getById(transfer.id);
        if (current?.railReference) {
          return { httpStatus: 201, body: serializeTransfer(current), replayed: false };
        }
      }
      throw new RailSubmitFailedError();
    }

    const updated = await this.persistRailReference(transfer, submitted.railReference);
    if (updated.status !== "pending") {
      await this.deps.rails.cancel({
        transferId: updated.id,
        railReference: updated.railReference,
      });
    }
    return { httpStatus: 201, body: serializeTransfer(updated), replayed: false };
  }

  private async createBook(request: BookTransferRequest, idempotencyKey: string): Promise<TransferCommandResult> {
    const source = await this.requireCustomerAccount(request.sourceAccountId);
    const destination = await this.requireCustomerAccount(request.destinationAccountId);

    const createdAt = this.now();
    const transfer: TransferRecord = {
      id: this.newTransferId(idempotencyKey),
      rail: "book",
      direction: "credit",
      amountCents: request.amountCents,
      currency: "CAD",
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      counterpartyName: null,
      counterpartyRouting: null,
      counterpartyAccount: null,
      counterpartyEmail: null,
      counterpartyPhone: null,
      cpaTransactionCode: null,
      interacDeliveryMode: null,
      status: "completed",
      returnCode: null,
      railReference: null,
      failureReason: null,
      createdAt,
      updatedAt: createdAt,
    };

    await this.deps.posting.postLockedTransfer({
      lockAccountIds: [source.id, destination.id],
      fundsCheck: { accountId: source.id, amountCents: request.amountCents },
      transfer,
      ledgerDraft: buildBookTransfer({
        sourceAccountId: source.id,
        destinationAccountId: destination.id,
        amountCents: request.amountCents,
        transferId: transfer.id,
        description: `Book transfer ${transfer.id}`,
      }),
      idempotencyKey,
    });

    return { httpStatus: 201, body: serializeTransfer(transfer), replayed: false };
  }

  private async recoverInProgress(
    key: string,
    request: CreateTransferRequest,
  ): Promise<TransferCommandResult | null> {
    const record = await this.deps.idempotency.get(key);
    if (!record) {
      return null;
    }
    if (record.state === "completed" && record.responseStatus !== null && record.responseBody) {
      return {
        httpStatus: record.responseStatus,
        body: JSON.parse(record.responseBody) as Record<string, unknown>,
        replayed: true,
      };
    }
    if (record.state !== "in_progress") {
      return null;
    }

    const transferId = record.transferId ?? this.newTransferId(key);
    const existing = await this.deps.transfers.getById(transferId);
    if (!existing) {
      let result: TransferCommandResult;
      try {
        result = await this.execute(request, key);
      } catch (error) {
        if (error instanceof RailReferencePersistError) {
          throw error;
        }
        const mapped = this.mapError(error);
        await this.completeKey(key, mapped);
        return mapped;
      }
      try {
        await this.completeKey(key, result);
      } catch {
        throw new RailReferencePersistError("failed to store Idempotency-Key response");
      }
      return { ...result, replayed: true };
    }

    return this.finishExistingTransfer(key, existing);
  }

  private async finishExistingTransfer(key: string, transfer: TransferRecord): Promise<TransferCommandResult> {
    const locked = await this.deps.posting.lockTransferForOutcome({
      transferId: transfer.id,
      lockAccountIds:
        transfer.destinationAccountId !== null
          ? [transfer.sourceAccountId, transfer.destinationAccountId]
          : [transfer.sourceAccountId],
    });

    if (locked.status === "failed") {
      const result = {
        httpStatus: 502,
        body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
        replayed: true,
      };
      await this.completeKey(key, result, locked.id);
      return result;
    }

    if (locked.status === "cancelled") {
      await this.deps.rails.cancel({
        transferId: locked.id,
        railReference: locked.railReference,
      });
      const result = { httpStatus: 201, body: serializeTransfer(locked), replayed: true };
      await this.completeKey(key, result);
      return result;
    }

    if (locked.rail === "book" || locked.status === "completed" || isTerminalTransferStatus(locked.status)) {
      const result = { httpStatus: 201, body: serializeTransfer(locked), replayed: true };
      await this.completeKey(key, result);
      return result;
    }

    let current = locked;
    if (!current.railReference && (current.rail === "eft" || current.rail === "interac")) {
      try {
        const submitted = await this.deps.rails.submit(
          {
            id: current.id,
            rail: current.rail,
            direction: current.direction,
            amountCents: current.amountCents,
            currency: "CAD",
            deliveryMode:
              current.rail === "interac"
                ? current.interacDeliveryMode === "autodeposit"
                  ? "autodeposit"
                  : "security_question"
                : undefined,
          },
          key,
        );
        current = await this.persistRailReference(current, submitted.railReference);
      } catch (error) {
        if (error instanceof RailReferencePersistError) {
          throw error;
        }
        if (current.rail === "interac") {
          const released = await this.releaseFailedInterac(current, error);
          if (!released) {
            const latest = await this.deps.transfers.getById(current.id);
            if (latest?.railReference) {
              current = latest;
            } else if (latest?.status === "failed") {
              const result = {
                httpStatus: 502,
                body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
                replayed: true,
              };
              await this.completeKey(key, result, current.id);
              return result;
            } else {
              throw error;
            }
          } else {
            const result = {
              httpStatus: 502,
              body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
              replayed: true,
            };
            await this.completeKey(key, result, current.id);
            return result;
          }
        } else {
          const released = await this.releaseFailedEft(current, error);
          if (!released) {
            const latest = await this.deps.transfers.getById(current.id);
            if (latest?.railReference) {
              current = latest;
            } else if (latest?.status === "failed") {
              const result = {
                httpStatus: 502,
                body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
                replayed: true,
              };
              await this.completeKey(key, result, current.id);
              return result;
            } else {
              throw error;
            }
          } else {
            const result = {
              httpStatus: 502,
              body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
              replayed: true,
            };
            await this.completeKey(key, result, current.id);
            return result;
          }
        }
      }
    }

    if (current.status !== "pending") {
      if (current.status === "cancelled" || current.status === "failed") {
        await this.deps.rails.cancel({
          transferId: current.id,
          railReference: current.railReference,
        });
      }
      if (current.status === "failed") {
        const result = {
          httpStatus: 502,
          body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
          replayed: true,
        };
        await this.completeKey(key, result, current.id);
        return result;
      }
    }

    const result = { httpStatus: 201, body: serializeTransfer(current), replayed: true };
    await this.completeKey(key, result);
    return result;
  }

  private async completeKey(
    key: string,
    result: TransferCommandResult,
    transferId?: string | null,
  ): Promise<void> {
    await this.deps.idempotency.complete(key, {
      transferId: transferId ?? (typeof result.body.id === "string" ? result.body.id : null),
      responseStatus: result.httpStatus,
      responseBody: JSON.stringify(result.body),
    });
  }

  private async persistRailReference(transfer: TransferRecord, railReference: string): Promise<TransferRecord> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const updated = await this.deps.transfers.update(transfer.id, {
          railReference,
          updatedAt: this.now(),
        });
        if (updated.railReference === railReference) {
          await this.deps.reconcileWebhooks?.(updated.id, railReference);
          return updated;
        }
      } catch {
        try {
          const current = await this.deps.transfers.getById(transfer.id);
          if (current?.railReference === railReference) {
            await this.deps.reconcileWebhooks?.(current.id, railReference);
            return current;
          }
        } catch {
          // Keep retrying; a read failure must not seal the Idempotency-Key.
        }
      }
    }

    try {
      const current = await this.deps.transfers.getById(transfer.id);
      if (current?.railReference === railReference) {
        await this.deps.reconcileWebhooks?.(current.id, railReference);
        return current;
      }
    } catch {
      throw new RailReferencePersistError();
    }
    throw new RailReferencePersistError();
  }

  private async releaseFailedInterac(transfer: TransferRecord, cause: unknown): Promise<boolean> {
    const reason = cause instanceof Error ? cause.message : "rail submit failed";
    const failed = await this.deps.posting.failLockedTransfer({
      transferId: transfer.id,
      lockAccountIds: [transfer.sourceAccountId],
      failedAt: this.now(),
      failureReason: reason,
      ledgerDraft: buildPendingOutHoldRelease({
        customerAccountId: transfer.sourceAccountId,
        clearingAccountId: SYSTEM_ACCOUNT_IDS.interacClearing,
        amountCents: transfer.amountCents,
        transferId: transfer.id,
        description: `Release Interac credit hold ${transfer.id}`,
      }),
    });
    if (failed.status !== "failed") {
      return false;
    }
    await this.deps.rails.cancel({
      transferId: transfer.id,
      railReference: transfer.railReference,
    });
    return true;
  }

  private async releaseFailedEft(transfer: TransferRecord, cause: unknown): Promise<boolean> {
    const reason = cause instanceof Error ? cause.message : "rail submit failed";
    const ledgerDraft =
      transfer.direction === "credit"
        ? buildPendingOutHoldRelease({
            customerAccountId: transfer.sourceAccountId,
            clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
            amountCents: transfer.amountCents,
            transferId: transfer.id,
            description: `Release EFT credit hold ${transfer.id}`,
          })
        : buildPendingInRelease({
            customerAccountId: transfer.sourceAccountId,
            clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
            amountCents: transfer.amountCents,
            transferId: transfer.id,
            description: `Release EFT debit pending in ${transfer.id}`,
          });
    const failed = await this.deps.posting.failLockedTransfer({
      transferId: transfer.id,
      lockAccountIds: [transfer.sourceAccountId],
      failedAt: this.now(),
      failureReason: reason,
      ledgerDraft,
    });
    return failed.status === "failed";
  }

  private async requireCustomerAccount(accountId: string) {
    const account = await this.deps.accounts.getById(accountId);
    if (!account || account.kind !== "customer") {
      throw new AccountNotFoundError(accountId);
    }
    return account;
  }

  private mapError(error: unknown): TransferCommandResult {
    if (error instanceof DomainError) {
      return { httpStatus: error.httpStatus, body: errorBody(error), replayed: false };
    }
    const message = error instanceof Error ? error.message : "Unexpected error";
    return { httpStatus: 500, body: { error: { code: "INTERNAL_ERROR", message } }, replayed: false };
  }

  private startLeaseHeartbeat(key: string): { stop: () => Promise<void> } {
    let inFlight = Promise.resolve();
    const heartbeat = setInterval(() => {
      inFlight = this.deps.idempotency.renew(key).then(
        () => undefined,
        () => undefined,
      );
    }, IDEMPOTENCY_LEASE_RENEW_MS);
    heartbeat.unref?.();
    return {
      stop: async () => {
        clearInterval(heartbeat);
        await inFlight;
      },
    };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private newTransferId(idempotencyKey: string): string {
    return this.deps.newTransferId?.() ?? transferIdForKey(idempotencyKey);
  }
}
