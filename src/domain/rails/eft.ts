import { CpaTransactionCodeRequiredError, InvalidRoutingNumberError, ValidationFailedError } from "../errors";

export const CA_CPA_ROUTING = /^0\d{8}$/;
export const EFT_ACCOUNT_NUMBER = /^\d{7,12}$/;
export const CPA_TRANSACTION_CODE = /^\d{3}$/;

export function isCaCpaRouting(value: unknown): value is string {
  return typeof value === "string" && CA_CPA_ROUTING.test(value);
}

export function isEftAccountNumber(value: unknown): value is string {
  return typeof value === "string" && EFT_ACCOUNT_NUMBER.test(value);
}

export function isCpaTransactionCode(value: unknown): value is string {
  return typeof value === "string" && CPA_TRANSACTION_CODE.test(value);
}

export function assertCaCpaRouting(value: unknown): string {
  if (!isCaCpaRouting(value)) {
    throw new InvalidRoutingNumberError();
  }
  return value;
}

export function assertEftAccountNumber(value: unknown): string {
  if (!isEftAccountNumber(value)) {
    throw new ValidationFailedError("EFT account number must be 7-12 digits");
  }
  return value;
}

export function assertCpaTransactionCode(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    throw new CpaTransactionCodeRequiredError();
  }
  if (!isCpaTransactionCode(value)) {
    throw new CpaTransactionCodeRequiredError("CPA transaction code must be exactly 3 digits");
  }
  return value;
}
