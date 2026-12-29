import { z } from "zod";
import {
  InteracContactRequiredError,
  InteracDebitNotAllowedError,
  ValidationFailedError,
} from "../errors";

export const INTERAC_MOBILE = /^(\+1)?\d{10}$/;
export const INTERAC_DELIVERY_MODES = ["autodeposit", "security_question"] as const;
export type InteracDeliveryMode = (typeof INTERAC_DELIVERY_MODES)[number];

const emailSchema = z.string().email();

export function isInteracEmail(value: unknown): value is string {
  return typeof value === "string" && emailSchema.safeParse(value).success;
}

export function isInteracMobile(value: unknown): value is string {
  return typeof value === "string" && INTERAC_MOBILE.test(value);
}

export function isInteracDeliveryMode(value: unknown): value is InteracDeliveryMode {
  return typeof value === "string" && (INTERAC_DELIVERY_MODES as readonly string[]).includes(value);
}

export function assertInteracCredit(direction: unknown): "credit" {
  if (direction === "debit") {
    throw new InteracDebitNotAllowedError();
  }
  if (direction !== "credit") {
    throw new ValidationFailedError("Interac direction must be credit");
  }
  return "credit";
}

export function assertInteracContact(counterparty: {
  email?: unknown;
  mobile?: unknown;
} | null): { email?: string; mobile?: string } {
  if (!counterparty) {
    throw new InteracContactRequiredError();
  }

  const email = counterparty.email;
  const mobile = counterparty.mobile;
  const hasEmail = email !== undefined && email !== null && email !== "";
  const hasMobile = mobile !== undefined && mobile !== null && mobile !== "";

  if (!hasEmail && !hasMobile) {
    throw new InteracContactRequiredError();
  }
  if (hasEmail && !isInteracEmail(email)) {
    throw new InteracContactRequiredError("Interac email must be a valid email address");
  }
  if (hasMobile && !isInteracMobile(mobile)) {
    throw new InteracContactRequiredError("Interac mobile must be 10 digits with an optional +1 prefix");
  }

  return {
    email: hasEmail ? (email as string) : undefined,
    mobile: hasMobile ? (mobile as string) : undefined,
  };
}

export function assertInteracRejectsBankNumbers(counterparty: Record<string, unknown> | null): void {
  if (!counterparty) {
    return;
  }
  if ("routingNumber" in counterparty || "accountNumber" in counterparty) {
    throw new ValidationFailedError("Interac transfers reject routing and account numbers");
  }
}

export function resolveInteracDeliveryMode(value: unknown): InteracDeliveryMode {
  if (value === undefined || value === null || value === "") {
    return "security_question";
  }
  if (!isInteracDeliveryMode(value)) {
    throw new ValidationFailedError("deliveryMode must be autodeposit or security_question");
  }
  return value;
}
