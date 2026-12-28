import { InvalidAmountError, InvalidCurrencyError } from "./errors";

export const CAD = "CAD" as const;
export type Currency = typeof CAD;

/** Integer CAD cents. Transfer and ledger entry amounts are always > 0. */
export type Cents = number;

export function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/**
 * Guard for a CAD money amount used on transfers and ledger entries.
 * Rejects fractional, zero, negative, NaN, Infinity, and values above
 * Number.MAX_SAFE_INTEGER.
 */
export function assertPositiveCents(value: unknown, label = "amountCents"): Cents {
  if (typeof value !== "number" || Number.isNaN(value) || !Number.isFinite(value)) {
    throw new InvalidAmountError(`${label} must be a finite integer number of CAD cents`);
  }
  if (!Number.isInteger(value)) {
    throw new InvalidAmountError(`${label} must be an integer number of CAD cents`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new InvalidAmountError(`${label} must be a safe integer no greater than Number.MAX_SAFE_INTEGER`);
  }
  if (value <= 0) {
    throw new InvalidAmountError(`${label} must be greater than zero`);
  }
  return value;
}

/** Guard for derived balances, which may be zero or negative. */
export function assertSafeCents(value: unknown, label = "cents"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new InvalidAmountError(`${label} must be a safe integer number of CAD cents`);
  }
  return value;
}

export function assertCad(currency: unknown): Currency {
  if (currency !== CAD) {
    throw new InvalidCurrencyError();
  }
  return CAD;
}

export function addCents(left: number, right: number): number {
  return assertSafeCents(assertSafeCents(left) + assertSafeCents(right));
}

export function subtractCents(left: number, right: number): number {
  return assertSafeCents(assertSafeCents(left) - assertSafeCents(right));
}

/**
 * Format CAD cents as dollars at the UI edge only.
 * Uses integer division so money math never goes through floats.
 */
export function formatCad(cents: number): string {
  const safe = assertSafeCents(cents);
  const sign = safe < 0 ? "-" : "";
  const absolute = Math.abs(safe);
  const dollars = Math.trunc(absolute / 100);
  const remainder = absolute % 100;
  return `${sign}$${dollars}.${remainder.toString().padStart(2, "0")} CAD`;
}
