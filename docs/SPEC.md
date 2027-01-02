# Canadian Payment Rails POC — V1 Technical Spec & Rules

The build-ready V1 specification for the clean-room Canadian payment rails demo in CAD: architecture, schema, ledger math, API contracts, the local signed-webhook rail simulator, webhook handling, and four copy-ready starter rules files.

## Table of contents

- [Scope and design decisions](#scope-and-design-decisions)
- [Architecture and repository layout](#architecture-and-repository-layout)
- [Database schema](#database-schema)
- [Double-entry ledger and derived balances](#double-entry-ledger-and-derived-balances)
- [API contracts](#api-contracts)
  - [Rail validation rules](#rail-validation-rules)
  - [Request and response example](#request-and-response-example)
  - [Zod schemas](#zod-schemas)
  - [Error responses](#error-responses)
- [Local signed-webhook rail simulator](#local-signed-webhook-rail-simulator)
- [Webhooks: verification, deduplication, and state transitions](#webhooks-verification-deduplication-and-state-transitions)
- [Starter `.cursor/rules` files](#starter-cursorrules-files)
  - [`00-architecture-and-repo.mdc`](#00-architecture-and-repomdc)
  - [`10-double-entry-ledger.mdc`](#10-double-entry-ledgermdc)
  - [`20-canadian-rails-and-webhooks.mdc`](#20-canadian-rails-and-webhooksmdc)
  - [`30-testing-and-qa-evidence.mdc`](#30-testing-and-qa-evidencemdc)
- [Reference links](#reference-links)

| Field | Value |
| --- | --- |
| Owner | Ash Sayani |
| Source | Canadian Payment Rails POC — V1 PRD, back to EFT + Interac + Book in CAD (Dec 26, 2026) |
| Currency | CAD, integer cents only |
| Rails | Canadian EFT (`eft`), Interac e-Transfer (`interac`), Book (`book`) |
| Rail backend | `LocalCanadianRailSimulator` behind the `RailGateway` port |
| Stack | TypeScript, Next.js (App Router), Drizzle ORM (`drizzle-orm/pg-core`), PostgreSQL |
| Repo | Clean-room public GitHub repo |

## Scope and design decisions

| Item | Value | Detail |
| --- | --- | --- |
| Currency | CAD | Every amount is integer CAD cents (`amountCents`); PostgreSQL stores cents as `BIGINT`; schema checks `currency = 'CAD'` |
| Database | PostgreSQL | V1 uses PostgreSQL only. Local development runs Postgres with Docker Compose; CI uses a Postgres service container. Schema and repositories use Drizzle `drizzle-orm/pg-core`. |
| EFT routing | `ca_cpa` | 9 digits: `0` + 3-digit institution number + 5-digit transit number (for example `000494480`), plus a 7–12 digit account number |
| EFT transaction codes | 3-digit CPA code | Required on every EFT, for example `200` payroll, `450` miscellaneous payments |
| EFT returns | CPA return codes | `901` NSF (debit only), `902` Account Not Found, `903` Payment Stopped/Recalled; a return posts compensating reversal entries |
| Interac addressing | Email or mobile | Recipient email or mobile number; no routing or account number |
| Interac lifecycle | Autodeposit or security question | Autodeposit deposits automatically; otherwise the recipient deposits or declines, and an unclaimed transfer expires; the sender can cancel while pending |
| Rail backend | Local simulator | No external sandbox or API keys in V1; `RailGateway` keeps a real provider pluggable later |
| Webhook signing | `X-Signature` | Hex HMAC-SHA-256 of the raw body with `RAIL_WEBHOOK_SECRET`; `X-Event-ID` is stable across redeliveries and is the dedupe key |

> **V1 runs locally with no external rail provider.** The local simulator replaces any external sandbox, so the Calgary leadership demo stays fully Canadian and in CAD, and webhook, return, and fault scenarios are deterministic in local runs and CI. The `RailGateway` port keeps a real provider pluggable later.

CPA return code meanings were checked against a published Canadian EFT return code list: `901` NSF (debit only), `902` Account Not Found, `903` Payment Stopped/Recalled.

## Architecture and repository layout

```
canadian-payment-rails-poc/
├─ docs/
│  ├─ PRD.md
│  └─ SPEC.md
├─ .cursor/rules/
│  ├─ 00-architecture-and-repo.mdc
│  ├─ 10-double-entry-ledger.mdc
│  ├─ 20-canadian-rails-and-webhooks.mdc
│  └─ 30-testing-and-qa-evidence.mdc
├─ src/
│  ├─ domain/                     # pure TypeScript, zero framework or I/O imports
│  │  ├─ money.ts                 # Cents type, integer guards, CAD formatting
│  │  ├─ ledger.ts                # entry builders, zero-sum check, balance derivation
│  │  ├─ transfer-state.ts        # state machine + webhook transition matrix
│  │  ├─ rails/
│  │  │  ├─ eft.ts                # ca_cpa routing, account number, CPA transaction code
│  │  │  ├─ interac.ts            # credit-only, email/mobile, delivery mode
│  │  │  └─ book.ts               # internal account pair validation
│  │  └─ errors.ts                # typed domain errors -> HTTP codes
│  ├─ services/                   # orchestration; depends on ports, not frameworks
│  │  ├─ transfer-service.ts      # idempotency, holds, rail dispatch
│  │  ├─ webhook-service.ts       # verify -> dedupe -> transition
│  │  ├─ query-service.ts         # accounts, transfers, ledger reads
│  │  └─ ports.ts                 # LedgerRepo, TransferRepo, RailGateway interfaces
│  ├─ infra/
│  │  ├─ db/                      # Drizzle pg-core schema, migrations, repositories
│  │  └─ rail-simulator/
│  │     ├─ local-canadian-rail-simulator.ts  # LocalCanadianRailSimulator implements RailGateway
│  │     ├─ signer.ts             # HMAC-SHA-256 signing of outgoing webhooks
│  │     ├─ signature.ts          # HMAC-SHA-256 verify (timing-safe)
│  │     ├─ scheduler.ts          # configurable auto-settlement delays
│  │     └─ delivery.ts           # HTTP POST to /api/webhooks/rail, redelivery, fault modes
│  └─ app/
│     ├─ api/
│     │  ├─ transfers/route.ts
│     │  ├─ accounts/route.ts
│     │  ├─ ledger/route.ts
│     │  ├─ webhooks/rail/route.ts
│     │  └─ simulator/events/route.ts
│     ├─ accounts/                # FR-5 overview: available vs pending
│     ├─ send/                    # FR-5 rail-aware send form
│     ├─ transfers/               # FR-5 status feed
│     ├─ ledger/                  # FR-5 ledger explorer
│     └─ demo-controls/           # FR-5 Demo Controls / fault-injection panel
├─ tests/
│  ├─ unit/  integration/  e2e/   # Playwright in e2e/
│  └─ traceability/               # AC -> test map used by the QA agent
├─ docker-compose.yml             # local PostgreSQL for development
└─ .github/workflows/ci.yml       # includes a Postgres service container
```

Dependencies point inward: route handlers call services, services call domain logic and ports, and infra implements the ports. `src/domain/` and `src/services/` never import Next.js, so the ledger and state machine can be tested without a server.

Local development starts PostgreSQL with Docker Compose. GitHub Actions CI starts a Postgres service container for integration and Playwright runs.

## Database schema

Drizzle table definitions live in `src/infra/db/` and import from `drizzle-orm/pg-core`. CAD cent columns use Drizzle `bigint` mapped to PostgreSQL `BIGINT`. Timestamp columns use `TIMESTAMPTZ`. Boolean columns use `BOOLEAN`.

```sql
-- PostgreSQL schema for V1.
-- Money columns are BIGINT CAD cents. Never REAL/FLOAT/DOUBLE PRECISION.
-- Timestamps are TIMESTAMPTZ. Booleans are BOOLEAN.

CREATE TABLE accounts (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('customer', 'system')),
  normal_balance  TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  currency        TEXT NOT NULL DEFAULT 'CAD' CHECK (currency = 'CAD'),
  created_at      TIMESTAMPTZ NOT NULL
);
-- Seed system accounts: sys_eft_clearing, sys_interac_clearing, sys_opening_equity (credit-normal).

CREATE TABLE transfers (
  id                      TEXT PRIMARY KEY,
  rail                    TEXT NOT NULL CHECK (rail IN ('eft', 'interac', 'book')),
  direction               TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  amount_cents            BIGINT NOT NULL CHECK (amount_cents > 0),
  currency                TEXT NOT NULL DEFAULT 'CAD' CHECK (currency = 'CAD'),
  source_account_id       TEXT NOT NULL REFERENCES accounts(id),
  destination_account_id  TEXT REFERENCES accounts(id),       -- book only
  counterparty_name       TEXT,
  counterparty_routing    TEXT,                               -- eft: 9-digit ca_cpa
  counterparty_account    TEXT,                               -- eft: 7-12 digits
  counterparty_email      TEXT,                               -- interac
  counterparty_phone      TEXT,                               -- interac: mobile number
  cpa_transaction_code    TEXT CHECK (cpa_transaction_code IS NULL OR length(cpa_transaction_code) = 3),
  interac_delivery_mode   TEXT CHECK (interac_delivery_mode IS NULL OR interac_delivery_mode IN
                            ('autodeposit', 'security_question')),
  status                  TEXT NOT NULL CHECK (status IN
                            ('pending', 'completed', 'returned', 'declined', 'expired', 'cancelled', 'failed')),
  return_code             TEXT,                               -- CPA return code, e.g. 901, 902, 903
  rail_reference          TEXT UNIQUE,                        -- id assigned by the rail simulator
  failure_reason          TEXT,
  created_at              TIMESTAMPTZ NOT NULL,
  updated_at              TIMESTAMPTZ NOT NULL,
  CHECK (rail <> 'interac' OR direction = 'credit'),
  CHECK (rail <> 'eft' OR (counterparty_routing IS NOT NULL AND counterparty_account IS NOT NULL
                           AND cpa_transaction_code IS NOT NULL)),
  CHECK (rail <> 'interac' OR counterparty_email IS NOT NULL OR counterparty_phone IS NOT NULL),
  CHECK (rail <> 'book' OR (destination_account_id IS NOT NULL AND destination_account_id <> source_account_id))
);
CREATE INDEX transfers_source_idx ON transfers (source_account_id, created_at);
CREATE INDEX transfers_status_idx ON transfers (status);

CREATE TABLE ledger_transactions (
  id            TEXT PRIMARY KEY,
  transfer_id   TEXT REFERENCES transfers(id),
  kind          TEXT NOT NULL CHECK (kind IN
                  ('opening', 'hold', 'hold_release', 'settlement', 'reversal', 'book')),
  description   TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL,
  UNIQUE (transfer_id, kind)          -- a transfer posts each kind at most once
);
CREATE INDEX ledger_transactions_transfer_idx ON ledger_transactions (transfer_id);

CREATE TABLE ledger_entries (
  id                      TEXT PRIMARY KEY,
  ledger_transaction_id   TEXT NOT NULL REFERENCES ledger_transactions(id),
  account_id              TEXT NOT NULL REFERENCES accounts(id),
  direction               TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  layer                   TEXT NOT NULL CHECK (layer IN ('posted', 'pending_out', 'pending_in')),
  amount_cents            BIGINT NOT NULL CHECK (amount_cents > 0),
  currency                TEXT NOT NULL DEFAULT 'CAD' CHECK (currency = 'CAD'),
  created_at              TIMESTAMPTZ NOT NULL
);
CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id, layer, direction);
CREATE INDEX ledger_entries_txn_idx ON ledger_entries (ledger_transaction_id);
-- Append-only: BEFORE UPDATE / BEFORE DELETE triggers on ledger_entries and
-- ledger_transactions RAISE an error. Zero-sum per (transaction, layer) is
-- enforced by the domain ledger builder inside the same DB transaction.

CREATE TABLE idempotency_keys (
  key               TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 180),
  request_hash      TEXT NOT NULL,               -- SHA-256 of the canonical request body
  state             TEXT NOT NULL CHECK (state IN ('in_progress', 'completed')),
  transfer_id       TEXT REFERENCES transfers(id),
  response_status   INTEGER,
  response_body     TEXT,                        -- JSON replayed on duplicate requests
  created_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE webhook_events (
  event_id          TEXT PRIMARY KEY,            -- X-Event-ID
  event_name        TEXT NOT NULL,               -- body.event
  rail_reference    TEXT,
  transfer_id       TEXT REFERENCES transfers(id),
  payload           TEXT NOT NULL,               -- raw verified body
  outcome           TEXT NOT NULL CHECK (outcome IN ('applied', 'ignored', 'unmatched')),
  received_at       TIMESTAMPTZ NOT NULL,
  processed_at      TIMESTAMPTZ
);
CREATE INDEX webhook_events_ref_idx ON webhook_events (rail_reference);

-- Simulator-owned tables (only the simulator reads and writes these).
CREATE TABLE simulator_transfers (
  rail_reference    TEXT PRIMARY KEY,
  transfer_id       TEXT NOT NULL UNIQUE,
  rail              TEXT NOT NULL CHECK (rail IN ('eft', 'interac')),
  direction         TEXT NOT NULL,
  state             TEXT NOT NULL,               -- simulator-side lifecycle state
  auto_outcome      TEXT,                        -- outcome fired after the delay, if any
  deliver_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE simulator_events (
  event_id          TEXT PRIMARY KEY,            -- reused on every redelivery
  rail_reference    TEXT NOT NULL REFERENCES simulator_transfers(rail_reference),
  event_name        TEXT NOT NULL,
  payload           TEXT NOT NULL,               -- exact bytes signed and delivered
  created_at        TIMESTAMPTZ NOT NULL
);

CREATE TABLE simulator_deliveries (
  id                TEXT PRIMARY KEY,
  event_id          TEXT NOT NULL REFERENCES simulator_events(event_id),
  attempt           INTEGER NOT NULL,
  signature_mode    TEXT NOT NULL CHECK (signature_mode IN ('valid', 'invalid')),
  response_status   INTEGER,
  delivered_at      TIMESTAMPTZ NOT NULL
);
```

The six app tables keep the PRD's design, with `rail_reference` replacing any provider payment ID, and three `simulator_*` tables hold simulator state and delivery history. Ledger entries carry a `layer` so pending holds and settled money stay separate without ever updating a row. Unique constraints on `idempotency_keys.key`, `webhook_events.event_id`, `transfers.rail_reference`, and `(transfer_id, kind)` make duplicate requests and duplicate events safe at the database level.

## Double-entry ledger and derived balances

Customer accounts are credit-normal liabilities: money coming in is a credit, money going out is a debit. Each sum below runs over the entries of one account.

```
postedCents     = Σ posted credits     − Σ posted debits
pendingOutCents = Σ pending_out debits − Σ pending_out credits
pendingInCents  = Σ pending_in credits − Σ pending_in debits
availableCents  = postedCents − pendingOutCents
```

| Event | Layer | Entries |
| --- | --- | --- |
| Opening balance (seed) | `posted` | Debit `sys_opening_equity`, credit customer account |
| EFT credit or Interac credit created | `pending_out` | Debit customer account, credit `sys_eft_clearing` or `sys_interac_clearing` (the hold) |
| Outgoing completed (EFT settled, Interac deposited) | `pending_out`, then `posted` | Release the hold (credit customer, debit clearing), then post it (debit customer, credit clearing) |
| Outgoing returned, declined, expired, cancelled, or failed while pending | `pending_out` | Release the hold only (credit customer, debit clearing) |
| EFT credit returned after completed | `posted` | Compensating reversal (credit customer, debit clearing), storing the CPA return code |
| EFT debit created | `pending_in` | Debit `sys_eft_clearing`, credit customer account |
| EFT debit completed | `pending_in`, then `posted` | Release `pending_in`, then post (debit clearing, credit customer) |
| EFT debit returned (for example `901` NSF) | `pending_in` or `posted` | Release `pending_in` if still pending; compensating reversal if already completed |
| Book transfer | `posted` | Debit source customer account, credit destination customer account |

Worked example: an account has $100.00 CAD posted. An EFT credit of $40.00 places a hold, so `availableCents` is 6000 and `pendingOutCents` is 4000. If the payment completes, `postedCents` becomes 6000 and `availableCents` stays 6000. If it returns instead, the hold is released and `availableCents` goes back to 10000. A return after completion posts a reversal that brings `postedCents` and `availableCents` back to 10000.

## API contracts

| Endpoint | Behavior |
| --- | --- |
| `POST /api/transfers` | Requires `Idempotency-Key`. Validates by rail, reserves the key, posts the hold (outgoing) or `pending_in` (EFT debit), and submits `eft` and `interac` to the simulator through `RailGateway`. Returns 201 with `status: pending`. Book posts immediately and returns 201 with `status: completed`. A replay returns the stored create snapshot and body with header `Idempotent-Replayed: true`, even if the transfer was later cancelled. |
| `POST /api/transfers/:id/cancel` | Cancels a pending Interac e-Transfer: marks it `cancelled`, releases the hold, and tells the simulator to stop any scheduled delivery. Returns 409 `TRANSFER_NOT_PENDING` if the transfer is no longer pending. Returns 409 `CANCEL_NOT_SUPPORTED_FOR_RAIL` for EFT or Book. A late outcome against a terminal transfer is a no-op and posts no ledger entries. |
| `GET /api/accounts` | Lists customer accounts with `postedCents`, `availableCents`, `pendingOutCents`, and `pendingInCents`, all derived from ledger entries. |
| `GET /api/transfers` | Lists transfers newest first. Optional filters: `rail`, `status`, `accountId`, `limit`, `cursor`. |
| `GET /api/ledger` | Lists ledger transactions with their entries (account, direction, layer, `amountCents`). Optional filters: `accountId`, `transferId`, `limit`, `cursor`. |
| `POST /api/webhooks/rail` | Reads the raw body, verifies `X-Signature`, dedupes on `X-Event-ID`, applies the transition matrix, and returns 200 for applied, duplicate, ignored, and unmatched events. Returns 401 on a bad signature and 400 on malformed JSON. |
| `POST /api/simulator/events` | Demo and test trigger. Body: `transferId`, `outcome`, and delivery options (`duplicate`, `invalidSignature`, `delayMs`). Outcomes: `completed`, `returned` (with `returnCode`), `deposited`, `declined`, `expired`. Enabled only when `DEMO_CONTROLS_ENABLED=true`. |
| `GET /api/simulator/events` | Lists simulator events and delivery attempts for the Demo Controls panel and test assertions. |

### Rail validation rules

| Rail | Rules |
| --- | --- |
| All | `amountCents` is an integer, greater than 0, and at most `Number.MAX_SAFE_INTEGER`; `currency`, if sent, is `CAD`; `sourceAccountId` is an existing customer account |
| `eft` | `direction` is `credit` or `debit`; `counterparty.routingNumber` matches `^0\d{8}$` (`0` + 3-digit institution + 5-digit transit); `counterparty.accountNumber` is 7–12 digits; `cpaTransactionCode` is required and matches `^\d{3}$` |
| `interac` | `direction` must be `credit`; at least one of `counterparty.email` (valid email) or `counterparty.mobile` (10 digits, optional `+1`); `deliveryMode` is `autodeposit` or `security_question` (default `security_question`); routing and account numbers are rejected |
| `book` | `destinationAccountId` is a different existing customer account; no counterparty or CPA fields |

### Request and response example

```http
POST /api/transfers
Idempotency-Key: 7f1c2a4e-demo-0001
Content-Type: application/json

{
  "rail": "eft",
  "direction": "credit",
  "amountCents": 4000,
  "currency": "CAD",
  "sourceAccountId": "acct_operating",
  "cpaTransactionCode": "450",
  "counterparty": {
    "name": "Demo Vendor",
    "routingNumber": "000494480",
    "accountNumber": "0001007"
  }
}

201 Created
{
  "id": "tr_01J...",
  "rail": "eft",
  "direction": "credit",
  "amountCents": 4000,
  "currency": "CAD",
  "cpaTransactionCode": "450",
  "status": "pending",
  "railReference": "sim_7c2e...",
  "createdAt": "2026-12-26T21:15:00-07:00"
}
```

### Zod schemas

```typescript
import { z } from "zod";

export const cents = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const caCpa = z.string().regex(/^0\d{8}$/, "ca_cpa routing is 0 + institution(3) + transit(5)");
export const cpaCode = z.string().regex(/^\d{3}$/, "CPA transaction code is 3 digits");
export const cpaReturnCode = z.enum(["901", "902", "903"]);

const base = { amountCents: cents, currency: z.literal("CAD").default("CAD"), sourceAccountId: z.string().min(1) };

export const eftTransfer = z.object({
  ...base,
  rail: z.literal("eft"),
  direction: z.enum(["credit", "debit"]),
  cpaTransactionCode: cpaCode,
  counterparty: z.object({
    name: z.string().min(1),
    routingNumber: caCpa,
    accountNumber: z.string().regex(/^\d{7,12}$/),
  }).strict(),
}).strict();

export const interacTransfer = z.object({
  ...base,
  rail: z.literal("interac"),
  direction: z.literal("credit"),
  deliveryMode: z.enum(["autodeposit", "security_question"]).default("security_question"),
  counterparty: z.object({
    name: z.string().min(1),
    email: z.string().email().optional(),
    mobile: z.string().regex(/^(\+1)?\d{10}$/).optional(),
  }).strict().refine((c) => c.email || c.mobile, "email or mobile required"),
}).strict();

export const bookTransfer = z.object({
  ...base,
  rail: z.literal("book"),
  direction: z.literal("credit").default("credit"),
  destinationAccountId: z.string().min(1),
}).strict().refine((t) => t.destinationAccountId !== t.sourceAccountId, "accounts must differ");

export const createTransfer = z.discriminatedUnion("rail", [eftTransfer, interacTransfer, bookTransfer]);

export const simulatorTrigger = z.object({
  transferId: z.string().min(1),
  outcome: z.enum(["completed", "returned", "deposited", "declined", "expired"]),
  returnCode: cpaReturnCode.optional(),
  duplicate: z.boolean().default(false),
  invalidSignature: z.boolean().default(false),
  delayMs: z.number().int().min(0).default(0),
}).strict().refine((t) => t.outcome !== "returned" || !!t.returnCode, "returnCode required for returned");

export const accountView = z.object({
  id: z.string(),
  name: z.string(),
  currency: z.literal("CAD"),
  postedCents: z.number().int(),
  availableCents: z.number().int(),
  pendingOutCents: z.number().int(),
  pendingInCents: z.number().int(),
});
```

### Error responses

| Status | Error codes |
| --- | --- |
| 400 | `IDEMPOTENCY_KEY_REQUIRED`, `VALIDATION_FAILED`, `INVALID_ROUTING_NUMBER`, `CPA_TRANSACTION_CODE_REQUIRED`, `INTERAC_DEBIT_NOT_ALLOWED`, `INTERAC_CONTACT_REQUIRED` |
| 401 | `INVALID_SIGNATURE` (webhook only) |
| 404 | `ACCOUNT_NOT_FOUND`, `TRANSFER_NOT_FOUND`, simulator endpoints when Demo Controls are disabled |
| 409 | `IDEMPOTENCY_KEY_REUSED` (same key, different body), `IDEMPOTENCY_KEY_IN_PROGRESS`, `TRANSFER_NOT_PENDING` (cancel), `CANCEL_NOT_SUPPORTED_FOR_RAIL` (EFT or Book cancel) |
| 422 | `INSUFFICIENT_FUNDS` (available balance below an outgoing amount) |
| 502 | `RAIL_SUBMIT_FAILED` (simulator rejected the submission; hold released, transfer `failed`) |

Every error uses one shape: `{ "error": { "code": "...", "message": "..." } }`.

## Local signed-webhook rail simulator

| Capability | Behavior |
| --- | --- |
| Submission | `RailGateway.submit(transfer, idempotencyKey)` records a `simulator_transfers` row and returns a `railReference`. Resubmitting the same key returns the same reference. |
| Auto-settlement | Delays come from env: `SIM_EFT_SETTLE_DELAY_MS` (default `5000`), `SIM_INTERAC_AUTODEPOSIT_DELAY_MS` (default `5000`). After the delay the simulator fires `completed` for EFT, or `deposited` for Interac Autodeposit. Security-question Interac transfers wait for a trigger or expire after `SIM_INTERAC_EXPIRY_MS` (default `300000`). Unset env vars use those non-zero defaults; tests set `0` explicitly. Cancelled transfers drop any scheduled event. |
| Delivery | Each event is stored once in `simulator_events` with its `event_id`, then sent as an HTTP POST to `/api/webhooks/rail` with `X-Signature`, `X-Event-ID`, and `X-Delivery-ID` (unique per attempt). `deliverDueEvents` claims due rows with `FOR UPDATE SKIP LOCKED`, retries with backoff, and is exposed as `GET /api/cron/deliver-events` protected by `CRON_SECRET`. On Vercel + Neon, `DATABASE_URL` is the pooled app URL and `DATABASE_URL_UNPOOLED` is the direct migration URL. |
| Manual triggers | `POST /api/simulator/events` fires any valid outcome for a transfer immediately, including CPA returns with `901`, `902`, or `903`. |
| Fault injection | `duplicate: true` redelivers the same event with the same `X-Event-ID`; `invalidSignature: true` signs with the wrong secret; out-of-order delivery is produced by triggering a later outcome before an earlier one, or by delaying one delivery with `delayMs`. |
| Determinism | Tests set delays to 0 or drive time explicitly and use triggers only, so CI results never depend on timing. |

### Demo Controls panel

| Control | Effect |
| --- | --- |
| Settle | Fire `completed` for a pending EFT transfer |
| CPA return | Fire `returned` with `901`, `902`, or `903`, before or after settlement |
| Interac deposit | Fire `deposited` for a pending Interac transfer |
| Interac decline / expiry | Fire `declined` or `expired`; the hold is released |
| Duplicate webhook | Redeliver the last event with the same `X-Event-ID`; balances do not change |
| Out-of-order events | Deliver `returned` before `completed`; the late `completed` is ignored |
| Invalid signature | Deliver an event signed with the wrong secret; the webhook returns 401 and nothing is written |

## Webhooks: verification, deduplication, and state transitions

1. **Read the raw body** — Use `req.text()` and verify before parsing; re-serializing JSON can change the bytes and break the signature.
2. **Verify `X-Signature`** — Hex HMAC-SHA-256 of the raw body with `RAIL_WEBHOOK_SECRET`, compared in constant time. Reject with 401 and write nothing.
3. **Deduplicate on `X-Event-ID`** — Insert into `webhook_events` with the event ID as primary key. A conflict means a redelivery: return 200 with no ledger writes.
4. **Match the transfer** — Look up `transfers.rail_reference = data.railReference`, falling back to `data.transferId`. If the webhook arrives before the reference is saved, store it as `unmatched` and reconcile it right after the reference is saved.
5. **Apply the matrix in one DB transaction** — Lock the transfer row, decide from its current status and rail rather than arrival order, append ledger transactions, update the status, and record the event outcome.

```http
POST /api/webhooks/rail
Content-Type: application/json
X-Signature: 62d1745dcb53d510963cfb9d3588109903a9ff2cb895ea0f59e5ed38472f6ac8
X-Event-ID: evt_5b1f0c9a
X-Delivery-ID: dlv_0a77e1
X-Event-Time: 2026-12-26T21:16:04-07:00

{
  "event": "returned",
  "data": {
    "railReference": "sim_7c2e...",
    "transferId": "tr_01J...",
    "rail": "eft",
    "direction": "credit",
    "amountCents": 4000,
    "currency": "CAD",
    "returnCode": "902"
  }
}
```

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function signRailWebhook(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

export function verifyRailSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header || !/^[0-9a-f]{64}$/i.test(header)) return false;
  const a = Buffer.from(signRailWebhook(rawBody, secret), "hex");
  const b = Buffer.from(header, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

// Route handler: read the raw body BEFORE JSON.parse, because the signature covers the exact bytes.
// export async function POST(req: Request) {
//   const raw = await req.text();
//   if (!verifyRailSignature(raw, req.headers.get("x-signature"), env.RAIL_WEBHOOK_SECRET))
//     return Response.json({ error: { code: "INVALID_SIGNATURE" } }, { status: 401 });
//   return handleWebhook({ raw, eventId: req.headers.get("x-event-id") });
// }
```

| Current | Event | Next | Ledger effect |
| --- | --- | --- | --- |
| `pending` (EFT) | `completed` | `completed` | Release the hold or `pending_in`, then post the settlement |
| `pending` (Interac) | `deposited` | `completed` | Release the hold, then post the settlement |
| `pending` (EFT) | `returned` | `returned` | Release the hold or `pending_in`; store `return_code` |
| `pending` (Interac) | `declined`, `expired` | `declined` or `expired` | Release the hold |
| `pending` (Interac) | `cancelled` | `cancelled` | Release the hold (sender cancel) |
| `pending` | `failed` | `failed` | Release the hold or `pending_in`; store `failure_reason` |
| `completed` (EFT) | `returned` | `returned` | Post compensating reversal entries in the `posted` layer; store `return_code` |
| `completed` | `completed`, `deposited` | `completed` | No-op (already settled) |
| `returned`, `declined`, `expired`, `cancelled`, `failed` | Any | Unchanged | Terminal states never move backward; record the event as `ignored` |
| Book `completed` | Any | `completed` | Book settles locally and emits no rail webhooks |

Because the simulator can deliver events in any order, the matrix decides from the transfer's current status: a return while pending only releases the hold, a return after completion posts a reversal, and a late `completed` or `deposited` after a terminal state is ignored.

## Starter `.cursor/rules` files

Copy each block into `.cursor/rules/` under the file name in its heading. The live copies of these files are already committed under [`.cursor/rules/`](../.cursor/rules/).

### `00-architecture-and-repo.mdc`

```markdown
---
description: Architecture, repository boundaries, and clean-room rules for the Canadian Payment Rails POC
alwaysApply: true
---

# Architecture and repo

## Clean-room boundary
- This is a public, clean-room repository. Never add Neo Financial code, schemas, credentials, internal service names, or internal terminology to code, docs, tests, fixtures, commit messages, or Jira text.
- Never commit secrets. Keep .env* out of git and document variables in .env.example with empty values (DATABASE_URL, RAIL_WEBHOOK_SECRET, DEMO_CONTROLS_ENABLED, simulator delays).

## Database
- V1 uses PostgreSQL. Define tables with Drizzle ORM from drizzle-orm/pg-core.
- Persist CAD cents as PostgreSQL BIGINT.
- Local development runs PostgreSQL with Docker Compose. CI uses a Postgres service container.

## Layers
- src/domain/: pure TypeScript. No imports from next, react, the database driver, or HTTP clients.
- src/services/: orchestration (transfers, webhooks, queries). Depends on ports in src/services/ports.ts only.
- src/infra/: Drizzle pg-core repositories and LocalCanadianRailSimulator implement those ports.
- Rails are reached only through the RailGateway port, so a real Canadian payment provider can be added later without changing domain or services.
- src/app/api/: thin route handlers that parse input, call a service, and map typed domain errors to HTTP responses.
- src/app/ pages: UI only, including the Demo Controls panel. Never write ledger tables directly.

## V1 dependencies
- V1 runs fully locally in CAD with the local rail simulator. Do not add external payment sandbox accounts, provider SDKs, or provider API keys.

## Checks before opening a PR
- A search for Next.js imports (next, next/...) in src/domain and src/services returns nothing.
- Typecheck, unit, integration, and Playwright E2E pass locally.
- Every Jira acceptance criterion touched by the change has a named test.
```

### `10-double-entry-ledger.mdc`

```markdown
---
description: CAD money, double-entry ledger, and idempotency invariants
alwaysApply: true
---

# Double-entry ledger

## Money
- Store and compute every amount as integer CAD cents (amountCents: number, safe integer, > 0 for transfers). currency is always CAD.
- Persist CAD cents as PostgreSQL BIGINT through Drizzle drizzle-orm/pg-core bigint columns.
- Never use floats, parseFloat, toFixed for math, or REAL/FLOAT/DOUBLE PRECISION columns. Format dollars only at the UI edge.

## Double-entry ledger
- ledger_transactions and ledger_entries are append-only. Never UPDATE or DELETE them; correct mistakes with new reversal transactions.
- Every ledger transaction balances within each layer: sum(debits) === sum(credits) for posted, pending_out, and pending_in.
- Build entries only through the domain ledger builders, and write the transaction and its entries in one DB transaction.
- No balance column anywhere. Derive balances from ledger_entries:
  - postedCents = posted credits - posted debits
  - pendingOutCents = pending_out debits - pending_out credits
  - pendingInCents = pending_in credits - pending_in debits
  - availableCents = postedCents - pendingOutCents
- Outgoing EFT credits and Interac credits reduce availableCents immediately through a pending_out hold.
- Incoming EFT debits never increase availableCents until completed.
- CPA returns and Interac declined, expired, or cancelled outcomes release the hold while pending; an EFT return after completion posts compensating reversal entries.

## Idempotency
- POST /api/transfers requires an Idempotency-Key header (1-180 chars); a missing key returns 400.
- Reserve the key with a unique insert before any ledger write or rail submission.
- Same key + same request hash: return the stored response, with no new ledger entries and no new simulator submission.
- Same key + different request hash: return 409 IDEMPOTENCY_KEY_REUSED.
- Pass the same Idempotency-Key to RailGateway.submit.
- UNIQUE (transfer_id, kind) on ledger_transactions prevents posting the same hold, settlement, or reversal twice.
```

### `20-canadian-rails-and-webhooks.mdc`

```markdown
---
description: Canadian rail validation (EFT, Interac, Book), local signed-webhook simulator, and webhook safety
alwaysApply: true
---

# Canadian rails and webhooks

## Rail validation (POST /api/transfers)
- eft: direction credit or debit. counterparty.routingNumber matches ^0\d{8}$ (ca_cpa: 0 + 3-digit institution + 5-digit transit). counterparty.accountNumber is 7-12 digits. cpaTransactionCode is required and matches ^\d{3}$ (for example 200, 450).
- interac: direction credit only; reject debit. Require counterparty.email or counterparty.mobile. deliveryMode is autodeposit or security_question. Reject routing and account numbers.
- book: destinationAccountId is a different customer account. Settles immediately with posted entries and status completed.
- currency is always CAD.
- Validate with the Zod discriminated union on rail in src/domain; do not scatter rail checks in route handlers.

## Local signed-webhook rail simulator
- LocalCanadianRailSimulator implements RailGateway. V1 uses no external sandbox or provider API keys.
- The simulator delivers real HTTP POST webhooks to /api/webhooks/rail signed with hex HMAC-SHA-256 in X-Signature over the raw body.
- Each event keeps one X-Event-ID across redeliveries; X-Delivery-ID is unique per attempt.
- Auto-settlement delays are configurable; tests and CI use triggers or zero delays for determinism.
- Simulator trigger endpoints (/api/simulator/events) and the Demo Controls panel are available only when DEMO_CONTROLS_ENABLED=true.
- Only the simulator writes simulator_* tables; the app reads rail state only through webhooks and RailGateway.

## Webhooks (POST /api/webhooks/rail)
- Verify X-Signature with RAIL_WEBHOOK_SECRET, constant-time compare. Invalid: 401, no writes.
- Deduplicate by X-Event-ID. Duplicate: 200, no ledger writes.
- Decide transitions from the transfer's current status and rail, never from arrival order:
  - EFT pending + completed -> completed: release hold, post settlement.
  - Interac pending + deposited -> completed: release hold, post settlement.
  - pending + returned/declined/expired/cancelled/failed -> release hold.
  - EFT completed + returned -> returned: post compensating reversal entries and store the CPA return code (901, 902, 903).
  - returned, declined, expired, cancelled, and failed are terminal; a late completed or deposited is ignored.
- If a webhook arrives before the rail reference is saved, store it as unmatched and reconcile after saving the reference.
- Apply the event record, ledger writes, and status change in one DB transaction.
```

### `30-testing-and-qa-evidence.mdc`

```markdown
---
description: Testing, independent QA, and acceptance-criteria traceability
alwaysApply: true
---

# Testing and QA evidence

## Tests the implementing agent writes
- Unit tests for money guards, ledger builders, balance derivation, EFT/Interac/Book validators, webhook signatures, and the state-transition matrix.
- Integration tests for POST /api/transfers (each rail, each validation failure), idempotent replays, cancel, and webhook processing driven by the local simulator.
- Playwright E2E for the FR-5 views: accounts overview, send form, transfer status feed, ledger explorer, and Demo Controls.
- Name tests with the acceptance criterion they prove, for example "AC-3.2 duplicate Idempotency-Key returns original transfer".

## Independent QA agent (fresh context)
- Read only the Jira ticket acceptance criteria, docs/PRD.md, docs/SPEC.md, and the PR branch.
- Map every acceptance criterion to at least one named integration or Playwright test; add missing tests on the PR branch.
- Run adversarial cases: duplicate Idempotency-Key (same and different body), concurrent identical requests, duplicate webhook deliveries, returned before completed, completed after returned, webhook before rail reference saved, invalid X-Signature, bad ca_cpa routing, missing or non-3-digit CPA transaction code, CPA returns 901/902/903, Interac debit, Interac declined/expired/cancelled, book to the same account, insufficient funds.
- After every scenario, assert ledger invariants: zero-sum per transaction and layer, and derived CAD balances match expectations.

## Traceability table (post on the PR and the Jira ticket)
| AC | FR | Test | Result | Evidence |
| --- | --- | --- | --- | --- |
| AC-x.y | FR-n | test name | Pass/Fail | API output, DB assertion, or Playwright screenshot/trace |

- Any acceptance criterion without a passing test blocks QA sign-off.
- CI (.github/workflows/ci.yml) runs typecheck, unit, integration, and Playwright E2E against the local simulator and a Postgres service container as a required merge gate, with no external payment services.
- A human reviews the traceability table and evidence before merge.
```

## Reference links

- [CPA Standard 005 (EFT file standard)](https://www.payments.ca/sites/default/files/standard005eng.pdf) — Payments Canada
- [CPA transaction codes](https://www.td.com/ca/en/commercial-banking/wbb/help/wbweftcpacodes) — TD Commercial Banking
- [Canadian EFT return codes (901 NSF, 902 Account Not Found, 903 Payment Stopped)](https://www.kapcharge.com/customer-hub/eft-return-codes-ca) — Kapcharge Resource Centre
