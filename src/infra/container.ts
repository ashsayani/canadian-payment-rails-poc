import { getDb } from "./db/client";
import {
  DrizzleAccountRepository,
  DrizzleIdempotencyRepository,
  DrizzleLedgerRepository,
  DrizzleTransferPostingRepository,
  DrizzleTransferRepository,
} from "./db/repositories";
import { DrizzleWebhookProcessingRepository } from "./db/webhook-repository";
import {
  LocalCanadianRailSimulator,
  readDelayMs,
} from "./rail-simulator/local-canadian-rail-simulator";
import { LedgerService } from "../services/ledger-service";
import { QueryService } from "../services/query-service";
import { SimulatorService } from "../services/simulator-service";
import { TransferService } from "../services/transfer-service";
import { WebhookService } from "../services/webhook-service";
import type { RailGateway, SimulatorControl } from "../services/ports";

export interface CreateServicesOptions {
  railGateway?: RailGateway;
  simulator?: SimulatorControl;
}

export function createServices(options: CreateServicesOptions = {}) {
  const db = getDb();
  const accounts = new DrizzleAccountRepository(db);
  const ledger = new DrizzleLedgerRepository(db);
  const transfers = new DrizzleTransferRepository(db);
  const posting = new DrizzleTransferPostingRepository(db);
  const idempotency = new DrizzleIdempotencyRepository(db);
  const webhookProcessing = new DrizzleWebhookProcessingRepository(db);
  const webhookService = new WebhookService(webhookProcessing);
  const localSimulator = new LocalCanadianRailSimulator(db, {
    rejectSubmissions: process.env.SIM_REJECT_SUBMISSIONS === "true",
    eftSettleDelayMs: readDelayMs(process.env.SIM_EFT_SETTLE_DELAY_MS, 5_000),
    interacAutodepositDelayMs: readDelayMs(process.env.SIM_INTERAC_AUTODEPOSIT_DELAY_MS, 5_000),
    interacExpiryMs: readDelayMs(process.env.SIM_INTERAC_EXPIRY_MS, 300_000),
  });
  const simulator = options.simulator ?? localSimulator;
  const rails = options.railGateway ?? localSimulator;
  return {
    queryService: new QueryService(accounts, ledger),
    ledgerService: new LedgerService(ledger),
    webhookService,
    simulatorService: new SimulatorService(
      simulator,
      transfers,
      () => process.env.DEMO_CONTROLS_ENABLED === "true",
    ),
    transferService: new TransferService({
      accounts,
      ledger,
      transfers,
      posting,
      idempotency,
      rails,
      reconcileWebhooks: (transferId, railReference) => webhookService.reconcile(transferId, railReference),
    }),
    accounts,
    ledger,
    transfers,
    posting,
    idempotency,
    rails,
    simulator,
    webhookProcessing,
  };
}
