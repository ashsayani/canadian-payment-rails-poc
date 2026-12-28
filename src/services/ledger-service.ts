import { buildLedgerTransaction, type LedgerTransactionDraft } from "../domain/ledger";
import type { LedgerRepository, LedgerTransactionRecord } from "./ports";

export class LedgerService {
  constructor(private readonly ledgerRepo: LedgerRepository) {}

  async post(draft: LedgerTransactionDraft): Promise<LedgerTransactionRecord> {
    const validated = buildLedgerTransaction(draft);
    return this.ledgerRepo.postTransaction(validated);
  }
}
