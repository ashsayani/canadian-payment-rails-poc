export function buildWebhookPayload(input: {
  event: string;
  railReference: string;
  transferId: string;
  rail: string;
  direction: string;
  amountCents: number;
  returnCode?: string | null;
}): string {
  const data: Record<string, unknown> = {
    railReference: input.railReference,
    transferId: input.transferId,
    rail: input.rail,
    direction: input.direction,
    amountCents: input.amountCents,
    currency: "CAD",
  };
  if (input.returnCode) {
    data.returnCode = input.returnCode;
  }
  return JSON.stringify({ event: input.event, data });
}

export function deterministicEventId(railReference: string, eventName: string, returnCode?: string | null): string {
  const suffix = returnCode ? `:${returnCode}` : "";
  return `evt_${railReference}_${eventName}${suffix}`.replace(/[^a-zA-Z0-9_:-]/g, "");
}
