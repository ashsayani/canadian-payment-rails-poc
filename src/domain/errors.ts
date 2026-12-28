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
