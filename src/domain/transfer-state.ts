export const TERMINAL_TRANSFER_STATUSES = [
  "completed",
  "returned",
  "declined",
  "expired",
  "cancelled",
  "failed",
] as const;

export type TerminalTransferStatus = (typeof TERMINAL_TRANSFER_STATUSES)[number];

export function isTerminalTransferStatus(status: string): boolean {
  return (TERMINAL_TRANSFER_STATUSES as readonly string[]).includes(status);
}

export function isPendingTransferStatus(status: string): boolean {
  return status === "pending";
}
