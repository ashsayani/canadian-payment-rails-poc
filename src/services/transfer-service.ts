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
}

function hashRequest(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalizeJson(body)), "utf8").digest("hex");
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
      return this.replayOrWait(key, requestHash, reserved);
    }

    try {
      const result = await this.execute(request, key);
      await this.deps.idempotency.complete(key, {
        transferId: typeof result.body.id === "string" ? result.body.id : null,
        responseStatus: result.httpStatus,
        responseBody: JSON.stringify(result.body),
      });
      return result;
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
  }

  private async replayExisting(
    key: string,
    existing: IdempotencyRecord,
    rawBody: string,
  ): Promise<TransferCommandResult> {
    let requestHash: string;
    try {
      const parsedJson = JSON.parse(rawBody) as unknown;
      requestHash = hashRequest(parseCreateTransferRequest(parsedJson));
    } catch {
      throw new IdempotencyKeyReusedError();
    }
    return this.replayOrWait(key, requestHash, existing);
  }

  private async replayOrWait(
    key: string,
    requestHash: string,
    existing: { requestHash: string; state: string; responseStatus: number | null; responseBody: string | null },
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

    const recovered = await this.recoverInProgress(key);
    if (recovered) {
      return recovered;
    }

    throw new IdempotencyKeyInProgressError();
  }

  private async execute(request: CreateTransferRequest, idempotencyKey: string): Promise<TransferCommandResult> {
    if (request.rail === "eft") {
      return this.createEft(request, idempotencyKey);
    }
    if (request.rail === "book") {
      return this.createBook(request);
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

      await this.deps.rails.cancel({
        transferId: cancelled.id,
        railReference: cancelled.railReference,
      });

      return { httpStatus: 200, body: serializeTransfer(cancelled), replayed: false };
    } catch (error) {
      if (error instanceof TransferNotPendingError) {
        const current = await this.deps.transfers.getById(transferId);
        if (current?.status === "cancelled") {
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

    if (!isPendingTransferStatus(locked.status) || isTerminalTransferStatus(locked.status)) {
      if (locked.status === "cancelled") {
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
      id: this.newTransferId(),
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
      const updated = await this.deps.transfers.update(transfer.id, {
        railReference: submitted.railReference,
        updatedAt: this.now(),
      });
      return { httpStatus: 201, body: serializeTransfer(updated), replayed: false };
    } catch (error) {
      await this.releaseFailedEft(transfer, error);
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
      id: this.newTransferId(),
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
    });
    await this.attachTransferOrThrow(idempotencyKey, transfer.id);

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
      const current = await this.deps.transfers.getById(transfer.id);
      if (current?.railReference) {
        return { httpStatus: 201, body: serializeTransfer(current), replayed: false };
      }
      await this.releaseFailedInterac(transfer, error);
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

  private async createBook(request: BookTransferRequest): Promise<TransferCommandResult> {
    const source = await this.requireCustomerAccount(request.sourceAccountId);
    const destination = await this.requireCustomerAccount(request.destinationAccountId);

    const createdAt = this.now();
    const transfer: TransferRecord = {
      id: this.newTransferId(),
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
    });

    return { httpStatus: 201, body: serializeTransfer(transfer), replayed: false };
  }

  private async attachTransferOrThrow(key: string, transferId: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.deps.idempotency.attachTransfer(key, transferId);
        return;
      } catch {
        const current = await this.deps.idempotency.get(key);
        if (current?.transferId === transferId) {
          return;
        }
      }
    }
    throw new RailReferencePersistError("failed to attach transfer to Idempotency-Key");
  }

  private async persistRailReference(transfer: TransferRecord, railReference: string): Promise<TransferRecord> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const updated = await this.deps.transfers.update(transfer.id, {
          railReference,
          updatedAt: this.now(),
        });
        if (updated.railReference === railReference) {
          return updated;
        }
      } catch {
        try {
          const current = await this.deps.transfers.getById(transfer.id);
          if (current?.railReference === railReference) {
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
        return current;
      }
    } catch {
      throw new RailReferencePersistError();
    }
    throw new RailReferencePersistError();
  }

  private async recoverInProgress(key: string): Promise<TransferCommandResult | null> {
    const record = await this.deps.idempotency.get(key);
    if (!record || record.state !== "in_progress" || !record.transferId) {
      return null;
    }
    const transfer = await this.deps.transfers.getById(record.transferId);
    if (!transfer || transfer.rail !== "interac") {
      return null;
    }

    if (transfer.status !== "pending") {
      const result = {
        httpStatus: transfer.status === "failed" ? 502 : 201,
        body:
          transfer.status === "failed"
            ? { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } }
            : serializeTransfer(transfer),
        replayed: true,
      };
      await this.deps.idempotency.complete(key, {
        transferId: transfer.id,
        responseStatus: result.httpStatus,
        responseBody: JSON.stringify(result.body),
      });
      return result;
    }

    let railReference = transfer.railReference;
    if (!railReference) {
      try {
        const submitted = await this.deps.rails.submit(
          {
            id: transfer.id,
            rail: "interac",
            direction: "credit",
            amountCents: transfer.amountCents,
            currency: "CAD",
            deliveryMode:
              transfer.interacDeliveryMode === "autodeposit" ? "autodeposit" : "security_question",
          },
          key,
        );
        railReference = submitted.railReference;
      } catch (error) {
        await this.releaseFailedInterac(transfer, error);
        const result = {
          httpStatus: 502,
          body: { error: { code: "RAIL_SUBMIT_FAILED", message: "rail simulator rejected the submission" } },
          replayed: true,
        };
        await this.deps.idempotency.complete(key, {
          transferId: transfer.id,
          responseStatus: result.httpStatus,
          responseBody: JSON.stringify(result.body),
        });
        return result;
      }
    }

    const persisted = await this.persistRailReference(transfer, railReference);
    const result = { httpStatus: 201, body: serializeTransfer(persisted), replayed: true };
    await this.deps.idempotency.complete(key, {
      transferId: persisted.id,
      responseStatus: result.httpStatus,
      responseBody: JSON.stringify(result.body),
    });
    return result;
  }

  private async releaseFailedInterac(transfer: TransferRecord, cause: unknown): Promise<void> {
    const current = await this.deps.transfers.getById(transfer.id);
    if (current?.railReference) {
      return;
    }
    const reason = cause instanceof Error ? cause.message : "rail submit failed";
    await this.deps.posting.failLockedTransfer({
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
    await this.deps.rails.cancel({
      transferId: transfer.id,
      railReference: transfer.railReference,
    });
  }

  private async releaseFailedEft(transfer: TransferRecord, cause: unknown): Promise<void> {
    const reason = cause instanceof Error ? cause.message : "rail submit failed";
    if (transfer.direction === "credit") {
      await this.deps.ledger.postTransaction(
        buildPendingOutHoldRelease({
          customerAccountId: transfer.sourceAccountId,
          clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          amountCents: transfer.amountCents,
          transferId: transfer.id,
          description: `Release EFT credit hold ${transfer.id}`,
        }),
      );
    } else {
      await this.deps.ledger.postTransaction(
        buildPendingInRelease({
          customerAccountId: transfer.sourceAccountId,
          clearingAccountId: SYSTEM_ACCOUNT_IDS.eftClearing,
          amountCents: transfer.amountCents,
          transferId: transfer.id,
          description: `Release EFT debit pending in ${transfer.id}`,
        }),
      );
    }
    await this.deps.transfers.update(transfer.id, {
      status: "failed",
      failureReason: reason,
      updatedAt: this.now(),
    });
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

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private newTransferId(): string {
    return this.deps.newTransferId?.() ?? `tr_${crypto.randomUUID()}`;
  }
}
