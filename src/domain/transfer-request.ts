import { z } from "zod";
import {
  CpaTransactionCodeRequiredError,
  InvalidRoutingNumberError,
  ValidationFailedError,
} from "./errors";
import { assertCad, assertPositiveCents } from "./money";
import { assertDistinctBookAccounts } from "./rails/book";
import {
  assertCaCpaRouting,
  assertCpaTransactionCode,
  assertEftAccountNumber,
} from "./rails/eft";
import {
  assertInteracContact,
  assertInteracCredit,
  assertInteracRejectsBankNumbers,
  resolveInteracDeliveryMode,
} from "./rails/interac";

export const cents = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const caCpa = z.string().regex(/^0\d{8}$/, "ca_cpa routing is 0 + institution(3) + transit(5)");
export const cpaCode = z.string().regex(/^\d{3}$/, "CPA transaction code is 3 digits");

const base = {
  amountCents: cents,
  currency: z.literal("CAD").default("CAD"),
  sourceAccountId: z.string().min(1),
};

export const eftTransfer = z
  .object({
    ...base,
    rail: z.literal("eft"),
    direction: z.enum(["credit", "debit"]),
    cpaTransactionCode: cpaCode,
    counterparty: z
      .object({
        name: z.string().min(1),
        routingNumber: caCpa,
        accountNumber: z.string().regex(/^\d{7,12}$/),
      })
      .strict(),
  })
  .strict();

export const interacTransfer = z
  .object({
    ...base,
    rail: z.literal("interac"),
    direction: z.literal("credit"),
    deliveryMode: z.enum(["autodeposit", "security_question"]).default("security_question"),
    counterparty: z
      .object({
        name: z.string().min(1),
        email: z.string().email().optional(),
        mobile: z.string().regex(/^(\+1)?\d{10}$/).optional(),
      })
      .strict()
      .refine((counterparty) => Boolean(counterparty.email || counterparty.mobile), "email or mobile required"),
  })
  .strict();

export const bookTransfer = z
  .object({
    ...base,
    rail: z.literal("book"),
    direction: z.literal("credit").default("credit"),
    destinationAccountId: z.string().min(1),
  })
  .strict()
  .refine((transfer) => transfer.destinationAccountId !== transfer.sourceAccountId, "accounts must differ");

export const createTransfer = z.discriminatedUnion("rail", [eftTransfer, interacTransfer, bookTransfer]);

export type EftTransferRequest = z.infer<typeof eftTransfer>;
export type InteracTransferRequest = z.infer<typeof interacTransfer>;
export type BookTransferRequest = z.infer<typeof bookTransfer>;
export type CreateTransferRequest = z.infer<typeof createTransfer>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function inspectEftFields(body: Record<string, unknown>): void {
  const counterparty = asRecord(body.counterparty);
  assertCaCpaRouting(counterparty?.routingNumber);
  assertEftAccountNumber(counterparty?.accountNumber);
  assertCpaTransactionCode(body.cpaTransactionCode);
}

function isBlankContact(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function normalizeInteracBody(body: Record<string, unknown>): Record<string, unknown> {
  const counterparty = asRecord(body.counterparty);
  if (!counterparty) {
    return body;
  }
  const normalizedCounterparty = { ...counterparty };
  if (isBlankContact(normalizedCounterparty.email)) {
    delete normalizedCounterparty.email;
  }
  if (isBlankContact(normalizedCounterparty.mobile)) {
    delete normalizedCounterparty.mobile;
  }
  return { ...body, counterparty: normalizedCounterparty };
}

function inspectInteracFields(body: Record<string, unknown>): void {
  assertInteracCredit(body.direction);
  const counterparty = asRecord(body.counterparty);
  assertInteracRejectsBankNumbers(counterparty);
  assertInteracContact(counterparty);
  resolveInteracDeliveryMode(body.deliveryMode);
}

function mapZodError(error: z.ZodError, body: unknown): never {
  const record = asRecord(body);
  if (record?.rail === "eft") {
    const routingIssue = error.issues.find((issue) => issue.path.includes("routingNumber"));
    if (routingIssue) {
      throw new InvalidRoutingNumberError();
    }
    const cpaIssue = error.issues.find((issue) => issue.path.includes("cpaTransactionCode"));
    if (cpaIssue) {
      throw new CpaTransactionCodeRequiredError();
    }
  }

  const first = error.issues[0];
  throw new ValidationFailedError(first?.message ?? "request failed validation");
}

export function parseCreateTransferRequest(body: unknown): CreateTransferRequest {
  const record = asRecord(body);
  if (!record) {
    throw new ValidationFailedError("request body must be a JSON object");
  }

  if (record.currency !== undefined) {
    try {
      assertCad(record.currency);
    } catch {
      throw new ValidationFailedError("currency must be CAD");
    }
  }

  if (record.amountCents !== undefined) {
    try {
      assertPositiveCents(record.amountCents);
    } catch (error) {
      const message = error instanceof Error ? error.message : "amountCents is invalid";
      throw new ValidationFailedError(message);
    }
  }

  if (record.rail === "eft") {
    inspectEftFields(record);
  }

  const normalized = record.rail === "interac" ? normalizeInteracBody(record) : record;

  if (normalized.rail === "interac") {
    inspectInteracFields(normalized);
  }

  const parsed = createTransfer.safeParse(normalized);
  if (!parsed.success) {
    mapZodError(parsed.error, normalized);
  }

  if (parsed.data.rail === "book") {
    assertDistinctBookAccounts(parsed.data.sourceAccountId, parsed.data.destinationAccountId);
  }

  return parsed.data;
}

export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const canonical: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      canonical[key] = canonicalizeJson(record[key]);
    }
    return canonical;
  }
  return value;
}
