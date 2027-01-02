import { DemoControlsDisabledError, TransferNotFoundError, ValidationFailedError } from "../domain/errors";
import { parseSimulatorTrigger } from "../domain/webhook";
import type { SimulatorControl, SimulatorEventView, TransferRepository } from "./ports";

export class SimulatorService {
  constructor(
    private readonly control: SimulatorControl,
    private readonly transfers: TransferRepository,
    private readonly demoControlsEnabled: () => boolean,
  ) {}

  private assertEnabled(): void {
    if (!this.demoControlsEnabled()) {
      throw new DemoControlsDisabledError();
    }
  }

  async trigger(rawBody: string): Promise<{ eventId: string }> {
    this.assertEnabled();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody) as unknown;
    } catch {
      throw new ValidationFailedError("request body must be valid JSON");
    }
    const trigger = parseSimulatorTrigger(parsed);
    const transfer = await this.transfers.getById(trigger.transferId);
    if (!transfer) {
      throw new TransferNotFoundError(trigger.transferId);
    }
    if (transfer.rail === "book") {
      throw new ValidationFailedError("book transfers do not emit rail webhooks");
    }
    if (trigger.outcome === "returned" && transfer.rail !== "eft") {
      throw new ValidationFailedError("returned is only valid for EFT transfers");
    }
    if ((trigger.outcome === "deposited" || trigger.outcome === "declined" || trigger.outcome === "expired") && transfer.rail !== "interac") {
      throw new ValidationFailedError(`${trigger.outcome} is only valid for Interac transfers`);
    }
    if (trigger.outcome === "completed" && transfer.rail !== "eft") {
      throw new ValidationFailedError("completed is only valid for EFT transfers");
    }
    return this.control.trigger(trigger);
  }

  async listEvents(): Promise<SimulatorEventView[]> {
    this.assertEnabled();
    return this.control.listEvents();
  }
}
