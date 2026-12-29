import { getDb } from "./db/client";
import {
  DrizzleAccountRepository,
  DrizzleIdempotencyRepository,
  DrizzleLedgerRepository,
  DrizzleTransferPostingRepository,
  DrizzleTransferRepository,
} from "./db/repositories";
import {
  LocalCanadianRailSimulator,
  readDelayMs,
} from "./rail-simulator/local-canadian-rail-simulator";
import { LedgerService } from "../services/ledger-service";
import { QueryService } from "../services/query-service";
import { TransferService } from "../services/transfer-service";
import type { RailGateway } from "../services/ports";

export interface CreateServicesOptions {
  railGateway?: RailGateway;
}

export function createServices(options: CreateServicesOptions = {}) {
  const db = getDb();
  const accounts = new DrizzleAccountRepository(db);
  const ledger = new DrizzleLedgerRepository(db);
  const transfers = new DrizzleTransferRepository(db);
  const posting = new DrizzleTransferPostingRepository(db);
  const idempotency = new DrizzleIdempotencyRepository(db);
  const rails =
    options.railGateway ??
    new LocalCanadianRailSimulator(db, {
      rejectSubmissions: process.env.SIM_REJECT_SUBMISSIONS === "true",
      interacAutodepositDelayMs: readDelayMs(process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS, 5_000),
      interacExpiryMs: readDelayMs(process.env.SIM_INTERAC_EXPIRY_MS, 300_000),
    });
  return {
    queryService: new QueryService(accounts, ledger),
    ledgerService: new LedgerService(ledger),
    transferService: new TransferService({
      accounts,
      ledger,
      transfers,
      posting,
      idempotency,
      rails,
    }),
    accounts,
    ledger,
    transfers,
    posting,
    idempotency,
    rails,
  };
}
