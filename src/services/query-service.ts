import { deriveAccountBalances } from "../domain/ledger";
import type {
  AccountRepository,
  AccountView,
  LedgerListFilters,
  LedgerRepository,
  LedgerTransactionRecord,
} from "./ports";

export class QueryService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly ledger: LedgerRepository,
  ) {}

  async listCustomerAccounts(): Promise<AccountView[]> {
    const customerAccounts = await this.accounts.listCustomerAccounts();
    const entries = await this.ledger.listEntriesForAccounts(customerAccounts.map((account) => account.id));

    return customerAccounts.map((account) => {
      const accountEntries = entries.filter((entry) => entry.accountId === account.id);
      const balances = deriveAccountBalances(accountEntries);
      return {
        id: account.id,
        name: account.name,
        currency: "CAD",
        ...balances,
      };
    });
  }

  async listLedger(filters?: LedgerListFilters): Promise<LedgerTransactionRecord[]> {
    return this.ledger.listTransactions(filters);
  }
}
