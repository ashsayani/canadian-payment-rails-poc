export const TERMINAL_TRANSFER_STATUSES = [
  "completed",
  "returned",
  "declined",
  "expired",
  "cancelled",
  "failed",
] as const;

export type TerminalTransferStatus = (typeof TERMINAL_TRANSFER_STATUSES)[number];

export const WEBHOOK_EVENT_NAMES = [
  "completed",
  "returned",
  "deposited",
  "declined",
  "expired",
  "cancelled",
  "failed",
] as const;

export type WebhookEventName = (typeof WEBHOOK_EVENT_NAMES)[number];

export type TransferRailName = "eft" | "interac" | "book";
export type TransferDirectionName = "credit" | "debit";
export type TransferStatusName =
  | "pending"
  | "completed"
  | "returned"
  | "declined"
  | "expired"
  | "cancelled"
  | "failed";

export type WebhookLedgerAction =
  | "settle_outgoing"
  | "settle_incoming"
  | "release_outgoing"
  | "release_incoming"
  | "reverse_outgoing"
  | "reverse_incoming";

export type WebhookTransition =
  | {
      action: "apply";
      nextStatus: TransferStatusName;
      ledger: WebhookLedgerAction;
      storeReturnCode: boolean;
    }
  | { action: "ignore" };

export function isTerminalTransferStatus(status: string): boolean {
  return (TERMINAL_TRANSFER_STATUSES as readonly string[]).includes(status);
}

export function isPendingTransferStatus(status: string): boolean {
  return status === "pending";
}

export function isWebhookEventName(value: string): value is WebhookEventName {
  return (WEBHOOK_EVENT_NAMES as readonly string[]).includes(value);
}

export function decideWebhookTransition(input: {
  rail: TransferRailName;
  direction: TransferDirectionName;
  status: TransferStatusName;
  event: string;
}): WebhookTransition {
  if (input.rail === "book") {
    return { action: "ignore" };
  }

  if (input.status === "returned" || input.status === "declined" || input.status === "expired" || input.status === "cancelled" || input.status === "failed") {
    return { action: "ignore" };
  }

  if (input.status === "completed") {
    if (input.rail === "eft" && input.event === "returned") {
      return {
        action: "apply",
        nextStatus: "returned",
        ledger: input.direction === "credit" ? "reverse_outgoing" : "reverse_incoming",
        storeReturnCode: true,
      };
    }
    return { action: "ignore" };
  }

  if (input.status !== "pending") {
    return { action: "ignore" };
  }

  if (input.rail === "eft" && input.event === "completed") {
    return {
      action: "apply",
      nextStatus: "completed",
      ledger: input.direction === "credit" ? "settle_outgoing" : "settle_incoming",
      storeReturnCode: false,
    };
  }

  if (input.rail === "interac" && input.event === "deposited") {
    return {
      action: "apply",
      nextStatus: "completed",
      ledger: "settle_outgoing",
      storeReturnCode: false,
    };
  }

  if (input.rail === "eft" && input.event === "returned") {
    return {
      action: "apply",
      nextStatus: "returned",
      ledger: input.direction === "credit" ? "release_outgoing" : "release_incoming",
      storeReturnCode: true,
    };
  }

  if (input.rail === "interac" && (input.event === "declined" || input.event === "expired" || input.event === "cancelled")) {
    return {
      action: "apply",
      nextStatus: input.event,
      ledger: "release_outgoing",
      storeReturnCode: false,
    };
  }

  if (input.event === "failed") {
    return {
      action: "apply",
      nextStatus: "failed",
      ledger: input.rail === "eft" && input.direction === "debit" ? "release_incoming" : "release_outgoing",
      storeReturnCode: false,
    };
  }

  return { action: "ignore" };
}
