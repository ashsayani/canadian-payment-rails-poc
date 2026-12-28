import type { AccountBalances, LedgerTransactionDraft, PostedLedgerEntry } from "../domain/ledger";

export type AccountKind = "customer" | "system";
export type NormalBalance = "debit" | "credit";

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
