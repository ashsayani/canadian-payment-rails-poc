import { z } from "zod";
import { ValidationFailedError } from "./errors";
import { isWebhookEventName, type WebhookEventName } from "./transfer-state";

export const cpaReturnCode = z.enum(["901", "902", "903"]);

export const webhookPayloadSchema = z
  .object({
    event: z.string().min(1),
    data: z
      .object({
        railReference: z.string().min(1).optional(),
        transferId: z.string().min(1).optional(),
        rail: z.enum(["eft", "interac", "book"]).optional(),
        direction: z.enum(["credit", "debit"]).optional(),
        amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
        currency: z.literal("CAD").optional(),
        returnCode: z.string().optional(),
        failureReason: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export interface ParsedWebhookPayload {
  event: WebhookEventName;
  railReference: string | null;
  transferId: string | null;
  returnCode: string | null;
  failureReason: string | null;
}

export function parseWebhookPayload(raw: unknown): ParsedWebhookPayload {
  const parsed = webhookPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationFailedError(parsed.error.issues[0]?.message ?? "webhook payload failed validation");
  }
  if (!isWebhookEventName(parsed.data.event)) {
    throw new ValidationFailedError("webhook event name is invalid");
  }
  const returnCode = parsed.data.data.returnCode ?? null;
  if (parsed.data.event === "returned") {
    const code = cpaReturnCode.safeParse(returnCode);
    if (!code.success) {
      throw new ValidationFailedError("returnCode is required for returned and must be 901, 902, or 903");
    }
  }
  return {
    event: parsed.data.event,
    railReference: parsed.data.data.railReference ?? null,
    transferId: parsed.data.data.transferId ?? null,
    returnCode,
    failureReason: parsed.data.data.failureReason ?? null,
  };
}

export const simulatorTriggerSchema = z
  .object({
    transferId: z.string().min(1),
    outcome: z.enum(["completed", "returned", "deposited", "declined", "expired"]),
    returnCode: cpaReturnCode.optional(),
    duplicate: z.boolean().default(false),
    invalidSignature: z.boolean().default(false),
    delayMs: z.number().int().min(0).default(0),
  })
  .strict()
  .refine((trigger) => trigger.outcome !== "returned" || Boolean(trigger.returnCode), "returnCode required for returned");

export type SimulatorTrigger = z.infer<typeof simulatorTriggerSchema>;

export function parseSimulatorTrigger(body: unknown): SimulatorTrigger {
  const parsed = simulatorTriggerSchema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationFailedError(parsed.error.issues[0]?.message ?? "simulator trigger failed validation");
  }
  return parsed.data;
}
