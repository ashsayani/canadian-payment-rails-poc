export class DomainError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class InvalidAmountError extends DomainError {
  constructor(message: string) {
    super("INVALID_AMOUNT", message, 400);
    this.name = "InvalidAmountError";
  }
}

export class InvalidCurrencyError extends DomainError {
  constructor(message = "currency must be CAD") {
    super("INVALID_CURRENCY", message, 400);
    this.name = "InvalidCurrencyError";
  }
}

export class UnbalancedLedgerError extends DomainError {
  constructor(message: string) {
    super("UNBALANCED_LEDGER", message, 400);
    this.name = "UnbalancedLedgerError";
  }
}

export class InvalidLedgerError extends DomainError {
  constructor(message: string) {
    super("INVALID_LEDGER", message, 400);
    this.name = "InvalidLedgerError";
  }
}

export class AccountNotFoundError extends DomainError {
  constructor(accountId: string) {
    super("ACCOUNT_NOT_FOUND", `Account ${accountId} was not found`, 404);
    this.name = "AccountNotFoundError";
  }
}

export class ValidationFailedError extends DomainError {
  constructor(message: string) {
    super("VALIDATION_FAILED", message, 400);
    this.name = "ValidationFailedError";
  }
}

export class IdempotencyKeyRequiredError extends DomainError {
  constructor(message = "Idempotency-Key header is required") {
    super("IDEMPOTENCY_KEY_REQUIRED", message, 400);
    this.name = "IdempotencyKeyRequiredError";
  }
}

export class InvalidRoutingNumberError extends DomainError {
  constructor(message = "ca_cpa routing is 0 + institution(3) + transit(5)") {
    super("INVALID_ROUTING_NUMBER", message, 400);
    this.name = "InvalidRoutingNumberError";
  }
}

export class CpaTransactionCodeRequiredError extends DomainError {
  constructor(message = "CPA transaction code is required and must be 3 digits") {
    super("CPA_TRANSACTION_CODE_REQUIRED", message, 400);
    this.name = "CpaTransactionCodeRequiredError";
  }
}

export class InsufficientFundsError extends DomainError {
  constructor(message = "available balance is below the outgoing amount") {
    super("INSUFFICIENT_FUNDS", message, 422);
    this.name = "InsufficientFundsError";
  }
}

export class IdempotencyKeyReusedError extends DomainError {
  constructor(message = "Idempotency-Key was reused with a different request body") {
    super("IDEMPOTENCY_KEY_REUSED", message, 409);
    this.name = "IdempotencyKeyReusedError";
  }
}

export class IdempotencyKeyInProgressError extends DomainError {
  constructor(message = "Idempotency-Key is already in progress") {
    super("IDEMPOTENCY_KEY_IN_PROGRESS", message, 409);
    this.name = "IdempotencyKeyInProgressError";
  }
}

export class RailSubmitFailedError extends DomainError {
  constructor(message = "rail simulator rejected the submission") {
    super("RAIL_SUBMIT_FAILED", message, 502);
    this.name = "RailSubmitFailedError";
  }
}

export class InteracDebitNotAllowedError extends DomainError {
  constructor(message = "Interac transfers must be credits") {
    super("INTERAC_DEBIT_NOT_ALLOWED", message, 400);
    this.name = "InteracDebitNotAllowedError";
  }
}

export class InteracContactRequiredError extends DomainError {
  constructor(message = "Interac transfers require a valid email or mobile number") {
    super("INTERAC_CONTACT_REQUIRED", message, 400);
    this.name = "InteracContactRequiredError";
  }
}

export class TransferNotFoundError extends DomainError {
  constructor(transferId: string) {
    super("TRANSFER_NOT_FOUND", `Transfer ${transferId} was not found`, 404);
    this.name = "TransferNotFoundError";
  }
}

export class TransferNotPendingError extends DomainError {
  constructor(message = "transfer is no longer pending") {
    super("TRANSFER_NOT_PENDING", message, 409);
    this.name = "TransferNotPendingError";
  }
}

export class CancelNotSupportedForRailError extends DomainError {
  constructor(rail: string) {
    super("CANCEL_NOT_SUPPORTED_FOR_RAIL", `cancel is not supported for ${rail} transfers`, 409);
    this.name = "CancelNotSupportedForRailError";
  }
}

export class RailReferencePersistError extends DomainError {
  constructor(message = "failed to persist rail reference after simulator submission") {
    super("RAIL_REFERENCE_PERSIST_FAILED", message, 500);
    this.name = "RailReferencePersistError";
  }
}

export class InvalidSignatureError extends DomainError {
  constructor(message = "webhook signature is missing or invalid") {
    super("INVALID_SIGNATURE", message, 401);
    this.name = "InvalidSignatureError";
  }
}

export class DemoControlsDisabledError extends DomainError {
  constructor(message = "simulator endpoints are disabled") {
    super("NOT_FOUND", message, 404);
    this.name = "DemoControlsDisabledError";
  }
}

export class UnauthorizedCronError extends DomainError {
  constructor(message = "cron authorization failed") {
    super("UNAUTHORIZED", message, 401);
    this.name = "UnauthorizedCronError";
  }
}
