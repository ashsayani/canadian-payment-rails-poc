import { InvalidSignatureError, ValidationFailedError } from "../domain/errors";
import { parseWebhookPayload } from "../domain/webhook";
import type { WebhookProcessResult, WebhookProcessingRepository } from "./ports";

export interface WebhookHandleInput {
  rawBody: string;
  eventId: string | null;
  signatureValid: boolean;
}

export class WebhookService {
  constructor(
    private readonly processing: WebhookProcessingRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async handle(input: WebhookHandleInput): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
    if (!input.signatureValid) {
      throw new InvalidSignatureError();
    }

    const eventId = input.eventId?.trim() ?? "";
    if (!eventId) {
      throw new ValidationFailedError("X-Event-ID header is required");
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.rawBody) as unknown;
    } catch {
      throw new ValidationFailedError("webhook body must be valid JSON");
    }

    const payload = parseWebhookPayload(parsedJson);
    const result = await this.processing.processIncoming({
      eventId,
      eventName: payload.event,
      railReference: payload.railReference,
      transferId: payload.transferId,
      payload: input.rawBody,
      returnCode: payload.returnCode,
      failureReason: payload.failureReason,
      receivedAt: this.now(),
    });

    return {
      httpStatus: 200,
      body: {
        eventId,
        outcome: result.outcome,
        duplicate: result.duplicate,
      },
    };
  }

  async reconcile(transferId: string, railReference: string): Promise<void> {
    await this.processing.reconcileUnmatched({
      transferId,
      railReference,
      processedAt: this.now(),
    });
  }

  async getEvent(eventId: string) {
    return this.processing.getByEventId(eventId);
  }
}

export type { WebhookProcessResult };
