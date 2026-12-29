import type { AccountBalances, LedgerTransactionDraft, PostedLedgerEntry } from "../domain/ledger";


export type AccountKind = "customer" | "system";
export type NormalBalance = "debit" | "credit";
export type TransferRail = "eft" | "interac" | "book";
export type TransferDirection = "credit" | "debit";
export type TransferStatus =
  | "pending"
  | "completed"
  | "returned"
  | "declined"
  | "expired"
  | "cancelled"
  | "failed";
export type IdempotencyState = "in_progress" | "completed";

export interface AccountRecord {
  id: string;
  name: string;
  kind: AccountKind;
  normalBalance: NormalBalance;
  currency: "CAD";
  createdAt: Date;
}

export interface AccountView extends AccountBalances {
  id: string;
  name: string;
  currency: "CAD";
}

export interface LedgerTransactionRecord {
  id: string;
  transferId: string | null;
  kind: string;
  description: string;
  createdAt: Date;
  entries: PostedLedgerEntry[];
}

export interface LedgerListFilters {
  accountId?: string;
  transferId?: string;
  limit?: number;
  cursor?: string;
}

export interface TransferRecord {
  id: string;
  rail: TransferRail;
  direction: TransferDirection;
  amountCents: number;
  currency: "CAD";
  sourceAccountId: string;
  destinationAccountId: string | null;
  counterpartyName: string | null;
  counterpartyRouting: string | null;
  counterpartyAccount: string | null;
  counterpartyEmail: string | null;
  counterpartyPhone: string | null;
  cpaTransactionCode: string | null;
  interacDeliveryMode: string | null;
  status: TransferStatus;
  returnCode: string | null;
  railReference: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TransferPatch {
  status?: TransferStatus;
  railReference?: string | null;
  failureReason?: string | null;
  updatedAt: Date;
}

export interface IdempotencyRecord {
  key: string;
  requestHash: string;
  state: IdempotencyState;
  transferId: string | null;
  responseStatus: number | null;
  responseBody: string | null;
  createdAt: Date;
}

export type InteracDeliveryMode = "autodeposit" | "security_question";

export interface RailSubmitTransfer {
  id: string;
  rail: "eft" | "interac";
  direction: TransferDirection;
  amountCents: number;
  currency: "CAD";
  deliveryMode?: InteracDeliveryMode;
}

export interface RailCancelTransfer {
  transferId: string;
  railReference: string | null;
}

export interface RailSubmitResult {
  railReference: string;
  status: "pending";
}

export interface AccountRepository {
  listCustomerAccounts(): Promise<AccountRecord[]>;
  getById(id: string): Promise<AccountRecord | null>;
}

export interface LedgerRepository {
  postTransaction(draft: LedgerTransactionDraft): Promise<LedgerTransactionRecord>;
  listEntriesForAccounts(accountIds: string[]): Promise<PostedLedgerEntry[]>;
  listTransactions(filters?: LedgerListFilters): Promise<LedgerTransactionRecord[]>;
  countTransactions(): Promise<number>;
  countEntries(): Promise<number>;
}

export interface TransferRepository {
  insert(transfer: TransferRecord): Promise<TransferRecord>;
  update(id: string, patch: TransferPatch): Promise<TransferRecord>;
  getById(id: string): Promise<TransferRecord | null>;
  count(): Promise<number>;
}

export interface LockedTransferPost {
  lockAccountIds: string[];
  fundsCheck?: {
    accountId: string;
    amountCents: number;
  };
  transfer: TransferRecord;
  ledgerDraft: LedgerTransactionDraft;
  idempotencyKey: string;
}

export interface LockedTransferCancel {
  transferId: string;
  lockAccountIds: string[];
  ledgerDraft: LedgerTransactionDraft;
  cancelledAt: Date;
}

export interface LockedTransferFail {
  transferId: string;
  lockAccountIds: string[];
  ledgerDraft: LedgerTransactionDraft;
  failedAt: Date;
  failureReason: string;
}

export interface LockedOutcomeApply {
  transferId: string;
  lockAccountIds: string[];
}

export interface TransferPostingRepository {
  postLockedTransfer(input: LockedTransferPost): Promise<void>;
  cancelLockedTransfer(input: LockedTransferCancel): Promise<TransferRecord>;
  failLockedTransfer(input: LockedTransferFail): Promise<TransferRecord>;
  lockTransferForOutcome(input: LockedOutcomeApply): Promise<TransferRecord>;
}

export interface IdempotencyRepository {
  tryReserve(key: string, requestHash: string, createdAt: Date): Promise<IdempotencyRecord | null>;
  get(key: string): Promise<IdempotencyRecord | null>;
  complete(
    key: string,
    input: {
      transferId: string | null;
      responseStatus: number;
      responseBody: string;
    },
  ): Promise<void>;
  tryAcquire(key: string): Promise<boolean>;
  renew(key: string): Promise<boolean>;
  release(key: string): Promise<void>;
}

export interface RailGateway {
  submit(transfer: RailSubmitTransfer, idempotencyKey: string): Promise<RailSubmitResult>;
  cancel(transfer: RailCancelTransfer): Promise<void>;
}
