import { getDb } from "./db/client";
import { DrizzleAccountRepository, DrizzleLedgerRepository } from "./db/repositories";
import { LedgerService } from "../services/ledger-service";
import { QueryService } from "../services/query-service";

export function createServices() {
  const db = getDb();
  const accounts = new DrizzleAccountRepository(db);
  const ledger = new DrizzleLedgerRepository(db);
  return {
    queryService: new QueryService(accounts, ledger),
    ledgerService: new LedgerService(ledger),
    accounts,
    ledger,
  };
}
