import { InvalidLedgerError, UnbalancedLedgerError } from "./errors";
import {
  CAD,
  assertCad,
  assertPositiveCents,
  assertSafeCents,
  subtractCents,
  type Cents,
  type Currency,
} from "./money";

export const LEDGER_LAYERS = ["posted", "pending_out", "pending_in"] as const;
export type LedgerLayer = (typeof LEDGER_LAYERS)[number];

export const ENTRY_DIRECTIONS = ["debit", "credit"] as const;
export type EntryDirection = (typeof ENTRY_DIRECTIONS)[number];

export const LEDGER_TRANSACTION_KINDS = [
  "opening",
  "hold",
  "hold_release",
  "settlement",
  "reversal",
  "book",
] as const;
export type LedgerTransactionKind = (typeof LEDGER_TRANSACTION_KINDS)[number];

export const SYSTEM_ACCOUNT_IDS = {
  eftClearing: "sys_eft_clearing",
  interacClearing: "sys_interac_clearing",
  openingEquity: "sys_opening_equity",
} as const;

export interface LedgerEntryDraft {
  accountId: string;
  direction: EntryDirection;
  layer: LedgerLayer;
  amountCents: Cents;
  currency: Currency;
}

export interface LedgerTransactionDraft {
  transferId: string | null;
  kind: LedgerTransactionKind;
  description: string;
  entries: LedgerEntryDraft[];
}

export interface PostedLedgerEntry extends LedgerEntryDraft {
  id: string;
  ledgerTransactionId: string;
}

export interface AccountBalances {
  postedCents: number;
  pendingOutCents: number;
  pendingInCents: number;
  availableCents: number;
}

function isLayer(value: string): value is LedgerLayer {
  return (LEDGER_LAYERS as readonly string[]).includes(value);
}

function isDirection(value: string): value is EntryDirection {
  return (ENTRY_DIRECTIONS as readonly string[]).includes(value);
}

export function buildEntry(input: {
  accountId: string;
  direction: EntryDirection;
  layer: LedgerLayer;
  amountCents: unknown;
  currency?: unknown;
}): LedgerEntryDraft {
  if (!input.accountId) {
    throw new InvalidLedgerError("ledger entry requires an accountId");
  }
  if (!isDirection(input.direction)) {
    throw new InvalidLedgerError("ledger entry direction must be debit or credit");
  }
  if (!isLayer(input.layer)) {
    throw new InvalidLedgerError("ledger entry layer must be posted, pending_out, or pending_in");
  }

  return {
    accountId: input.accountId,
    direction: input.direction,
    layer: input.layer,
    amountCents: assertPositiveCents(input.amountCents),
    currency: assertCad(input.currency ?? CAD),
  };
}

export function assertBalancedByLayer(entries: readonly LedgerEntryDraft[]): void {
  if (entries.length === 0) {
    throw new InvalidLedgerError("ledger transaction must contain at least one entry");
  }

  const totals = new Map<LedgerLayer, { debit: number; credit: number }>();

  for (const entry of entries) {
    const amount = assertPositiveCents(entry.amountCents);
    assertCad(entry.currency);
    const current = totals.get(entry.layer) ?? { debit: 0, credit: 0 };
    if (entry.direction === "debit") {
      current.debit = assertSafeCents(current.debit + amount);
    } else if (entry.direction === "credit") {
      current.credit = assertSafeCents(current.credit + amount);
    } else {
      throw new InvalidLedgerError("ledger entry direction must be debit or credit");
    }
    totals.set(entry.layer, current);
  }

  for (const layer of LEDGER_LAYERS) {
    const layerTotals = totals.get(layer);
    if (!layerTotals) {
      continue;
    }
    if (layerTotals.debit !== layerTotals.credit) {
      throw new UnbalancedLedgerError(
        `ledger transaction is unbalanced in layer ${layer}: debits ${layerTotals.debit} !== credits ${layerTotals.credit}`,
      );
    }
  }
}

export function buildLedgerTransaction(input: {
  transferId?: string | null;
  kind: LedgerTransactionKind;
  description: string;
  entries: Array<{
    accountId: string;
    direction: EntryDirection;
    layer: LedgerLayer;
    amountCents: unknown;
    currency?: unknown;
  }>;
}): LedgerTransactionDraft {
  if (!input.description.trim()) {
    throw new InvalidLedgerError("ledger transaction requires a description");
  }
  if (!(LEDGER_TRANSACTION_KINDS as readonly string[]).includes(input.kind)) {
    throw new InvalidLedgerError("ledger transaction kind is invalid");
  }

  const entries = input.entries.map((entry) => buildEntry(entry));
  assertBalancedByLayer(entries);

  return {
    transferId: input.transferId ?? null,
    kind: input.kind,
    description: input.description,
    entries,
  };
}

export function buildOpeningTransaction(input: {
  customerAccountId: string;
  amountCents: unknown;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  return buildLedgerTransaction({
    transferId: null,
    kind: "opening",
    description: input.description ?? `Opening balance for ${input.customerAccountId}`,
    entries: [
      {
        accountId: SYSTEM_ACCOUNT_IDS.openingEquity,
        direction: "debit",
        layer: "posted",
        amountCents,
      },
      {
        accountId: input.customerAccountId,
        direction: "credit",
        layer: "posted",
        amountCents,
      },
    ],
  });
}

export function buildPendingOutHold(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "hold",
    description: input.description ?? `Pending out hold for ${input.customerAccountId}`,
    entries: [
      {
        accountId: input.customerAccountId,
        direction: "debit",
        layer: "pending_out",
        amountCents,
      },
      {
        accountId: input.clearingAccountId,
        direction: "credit",
        layer: "pending_out",
        amountCents,
      },
    ],
  });
}

export function buildPendingIn(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "hold",
    description: input.description ?? `Pending in for ${input.customerAccountId}`,
    entries: [
      {
        accountId: input.clearingAccountId,
        direction: "debit",
        layer: "pending_in",
        amountCents,
      },
      {
        accountId: input.customerAccountId,
        direction: "credit",
        layer: "pending_in",
        amountCents,
      },
    ],
  });
}

export function buildPendingOutHoldRelease(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "hold_release",
    description: input.description ?? `Release pending out hold for ${input.customerAccountId}`,
    entries: [
      {
        accountId: input.customerAccountId,
        direction: "credit",
        layer: "pending_out",
        amountCents,
      },
      {
        accountId: input.clearingAccountId,
        direction: "debit",
        layer: "pending_out",
        amountCents,
      },
    ],
  });
}

export function buildPendingInRelease(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "hold_release",
    description: input.description ?? `Release pending in for ${input.customerAccountId}`,
    entries: [
      {
        accountId: input.clearingAccountId,
        direction: "credit",
        layer: "pending_in",
        amountCents,
      },
      {
        accountId: input.customerAccountId,
        direction: "debit",
        layer: "pending_in",
        amountCents,
      },
    ],
  });
}

export function buildPostedSettlement(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  direction: "credit" | "debit";
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  const outgoing = input.direction === "credit";
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "settlement",
    description: input.description ?? `Settle transfer for ${input.customerAccountId}`,
    entries: outgoing
      ? [
          {
            accountId: input.customerAccountId,
            direction: "debit",
            layer: "posted",
            amountCents,
          },
          {
            accountId: input.clearingAccountId,
            direction: "credit",
            layer: "posted",
            amountCents,
          },
        ]
      : [
          {
            accountId: input.clearingAccountId,
            direction: "debit",
            layer: "posted",
            amountCents,
          },
          {
            accountId: input.customerAccountId,
            direction: "credit",
            layer: "posted",
            amountCents,
          },
        ],
  });
}

export function buildPostedReversal(input: {
  customerAccountId: string;
  clearingAccountId: string;
  amountCents: unknown;
  direction: "credit" | "debit";
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  const outgoing = input.direction === "credit";
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "reversal",
    description: input.description ?? `Reverse settled transfer for ${input.customerAccountId}`,
    entries: outgoing
      ? [
          {
            accountId: input.customerAccountId,
            direction: "credit",
            layer: "posted",
            amountCents,
          },
          {
            accountId: input.clearingAccountId,
            direction: "debit",
            layer: "posted",
            amountCents,
          },
        ]
      : [
          {
            accountId: input.clearingAccountId,
            direction: "credit",
            layer: "posted",
            amountCents,
          },
          {
            accountId: input.customerAccountId,
            direction: "debit",
            layer: "posted",
            amountCents,
          },
        ],
  });
}

export function buildBookTransfer(input: {
  sourceAccountId: string;
  destinationAccountId: string;
  amountCents: unknown;
  transferId?: string | null;
  description?: string;
}): LedgerTransactionDraft {
  const amountCents = assertPositiveCents(input.amountCents);
  if (!input.sourceAccountId || !input.destinationAccountId) {
    throw new InvalidLedgerError("book transfer requires source and destination accounts");
  }
  if (input.sourceAccountId === input.destinationAccountId) {
    throw new InvalidLedgerError("book transfer accounts must differ");
  }
  return buildLedgerTransaction({
    transferId: input.transferId ?? null,
    kind: "book",
    description: input.description ?? `Book transfer ${input.sourceAccountId} to ${input.destinationAccountId}`,
    entries: [
      {
        accountId: input.sourceAccountId,
        direction: "debit",
        layer: "posted",
        amountCents,
      },
      {
        accountId: input.destinationAccountId,
        direction: "credit",
        layer: "posted",
        amountCents,
      },
    ],
  });
}

export function deriveAccountBalances(
  entries: ReadonlyArray<Pick<LedgerEntryDraft, "direction" | "layer" | "amountCents">>,
): AccountBalances {
  let postedCredits = 0;
  let postedDebits = 0;
  let pendingOutDebits = 0;
  let pendingOutCredits = 0;
  let pendingInCredits = 0;
  let pendingInDebits = 0;

  for (const entry of entries) {
    const amount = assertPositiveCents(entry.amountCents);
    if (entry.layer === "posted" && entry.direction === "credit") {
      postedCredits = assertSafeCents(postedCredits + amount);
    } else if (entry.layer === "posted" && entry.direction === "debit") {
      postedDebits = assertSafeCents(postedDebits + amount);
    } else if (entry.layer === "pending_out" && entry.direction === "debit") {
      pendingOutDebits = assertSafeCents(pendingOutDebits + amount);
    } else if (entry.layer === "pending_out" && entry.direction === "credit") {
      pendingOutCredits = assertSafeCents(pendingOutCredits + amount);
    } else if (entry.layer === "pending_in" && entry.direction === "credit") {
      pendingInCredits = assertSafeCents(pendingInCredits + amount);
    } else if (entry.layer === "pending_in" && entry.direction === "debit") {
      pendingInDebits = assertSafeCents(pendingInDebits + amount);
    }
  }

  const postedCents = subtractCents(postedCredits, postedDebits);
  const pendingOutCents = subtractCents(pendingOutDebits, pendingOutCredits);
  const pendingInCents = subtractCents(pendingInCredits, pendingInDebits);
  const availableCents = subtractCents(postedCents, pendingOutCents);

  return {
    postedCents,
    pendingOutCents,
    pendingInCents,
    availableCents,
  };
}
