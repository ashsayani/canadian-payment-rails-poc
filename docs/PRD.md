# Canadian Payment Rails POC — V1 PRD

Clean-room TypeScript/Next.js Canadian banking app in CAD with Canadian EFT, Interac e-Transfer, and Book transfers, a local double-entry ledger, and a local signed-webhook rail simulator, built to showcase modern agentic AI coding workflows.

## Table of contents

- [Overview and goals](#overview-and-goals)
- [Payment rails in V1](#payment-rails-in-v1)
- [Local signed-webhook rail simulator](#local-signed-webhook-rail-simulator)
- [Functional requirements](#functional-requirements)
- [Payment and webhook lifecycle](#payment-and-webhook-lifecycle)
- [Engineering invariants](#engineering-invariants)
- [Agentic delivery workflow](#agentic-delivery-workflow)
- [Out of scope for V1](#out-of-scope-for-v1)
- [5-day build plan](#5-day-build-plan)
- [Definition of done](#definition-of-done)

## Overview and goals

| Field | Value |
| --- | --- |
| Owner | Ash Sayani |
| Status | Draft V1 PRD |
| Currency | CAD (integer cents) |
| Rails | Canadian EFT (`eft`), Interac e-Transfer (`interac`), Book (`book`) |
| Rail backend | Local signed-webhook rail simulator (`LocalCanadianRailSimulator`); no external sandbox or API keys |
| Stack | TypeScript, Next.js, PostgreSQL, Drizzle ORM (`drizzle-orm/pg-core`) |
| Issue tracker | Personal Jira Cloud (Atlassian MCP) |
| Repo scope | Clean-room public GitHub repo (zero proprietary code) |

This project is a 5-day V1 proof of concept that exercises real Canadian payment rails complexity: batch EFT credits and debits with CPA return reversals, Interac e-Transfer delivery outcomes, idempotency, signed webhooks, and double-entry accounting. It runs entirely in CAD against a local signed-webhook rail simulator in the repo, with no external sandbox or API keys, and serves as a hands-on testbed for agentic AI software delivery.

- Sharpen hands-on agentic AI workflows: spec-driven development, `.cursor/rules`, Jira MCP integration, Cloud Agents, independent QA verification, and automated diff review.
- Deliver a credible, fully Canadian live demo in CAD for Neo Financial leadership in Calgary, with deterministic webhook and return scenarios, to unlock full Grok Build features and Grok Bot usage.
- Publish a clean-room public GitHub repository demonstrating payments architecture and AI-assisted engineering discipline.

## Payment rails in V1

| Rail | Direction | Addressing and rules | Settlement and returns |
| --- | --- | --- | --- |
| Canadian EFT (`eft`) | Credit and Debit | `ca_cpa` routing (`0` + 3-digit institution + 5-digit transit), 7–12 digit account number, and 3-digit CPA transaction code (for example `200`, `450`) | Batch, 1–2 business days; pending hold until `completed` or CPA `returned` (`901` NSF, `902` Account Not Found, `903` Payment Stopped), reversible with compensating entries |
| Interac e-Transfer (`interac`) | Credit only | Recipient email or mobile number; Autodeposit or security-question delivery | Pending until `deposited`; `declined`, `expired`, or `cancelled` releases the hold |
| Book Transfer (`book`) | Credit (internal) | Originating and receiving internal account IDs on the local ledger | Instant posted settlement with zero external settlement lag |

> **Why a local simulator.** A local simulator keeps V1 fully Canadian and in CAD, removes any external sandbox dependency, and makes webhook timing, CPA returns, Interac outcomes, duplicates, and out-of-order events deterministic for local runs, CI, and the live demo.

## Local signed-webhook rail simulator

| Capability | Behavior |
| --- | --- |
| No external dependency | Runs inside the repo. V1 needs no sandbox signup, provider account, or API keys. |
| Signed webhooks | Sends real HTTP POST webhooks to `/api/webhooks/rail`, signed with hex HMAC-SHA-256 in `X-Signature` over the raw body, with a persistent `X-Event-ID` per event. |
| Auto-settlement | Configurable delays per rail move pending transfers forward automatically, so the demo can run hands-off. |
| Explicit triggers | `POST /api/simulator/events` fires a chosen outcome for a chosen transfer on demand. |
| Demo Controls panel | Buttons to fire `completed`, CPA `returned` (`901`/`902`/`903`), Interac `deposited`/`declined`/`expired`, duplicate deliveries, out-of-order events, and invalid signatures live in the demo. |
| Provider port | The simulator implements the `RailGateway` port, so a real payment provider can be plugged in later without changing the ledger or state machine. |

V1 has no sandbox signup or API-key prerequisite. The only secret is a local webhook signing secret shared between the simulator and `/api/webhooks/rail`.

## Functional requirements

| ID | Requirement | Detail | Status |
| --- | --- | --- | --- |
| FR-1 | Accounts and double-entry ledger | Every movement posts balanced debit and credit entries in CAD integer cents (`sum(debits) === sum(credits)`). Available and pending balances are derived strictly from ledger entries, never stored as a mutable `balance` column. | Must have |
| FR-2 | Rail-aware payment initiation | Single API surface (`POST /api/transfers`) dispatches `eft`, `interac`, and `book` transfers with strict rail validation (`ca_cpa` routing, account number, and CPA transaction code for EFT; email or mobile for Interac, credit only; internal account pair for Book). EFT and Interac are submitted to the local rail simulator through `RailGateway`. | Must have |
| FR-3 | Strict idempotency | Every transfer request requires an `Idempotency-Key` header. Replays return the original transfer record without creating duplicate ledger entries or duplicate simulator submissions. | Must have |
| FR-4 | Webhook settlement, returns, and Interac outcomes | Verify the simulator's HMAC-SHA-256 webhook signatures on `/api/webhooks/rail`, deduplicate events by `X-Event-ID`, transition `pending` transfers to `completed` (EFT settled, Interac deposited) or to `returned`, `declined`, `expired`, or `cancelled`, and post compensating reversal ledger entries on CPA returns and failed Interac transfers. Out-of-order events must not corrupt balances. | Must have |
| FR-5 | Minimal Next.js demo UI with Demo Controls | Five focused views: account overview (available vs. pending CAD balances), rail-aware send form (EFT, Interac, Book), live transfer status feed, double-entry ledger explorer showing every debit/credit pair, and a Demo Controls / fault-injection panel that triggers simulator outcomes live. | Must have |

## Payment and webhook lifecycle

```mermaid
sequenceDiagram
    participant UI as Next.js UI
    participant API as Transfer API
    participant Ledger as Local Ledger
    participant Sim as Local Rail Simulator

    UI->>API: POST /api/transfers (Idempotency-Key)
    API->>Ledger: Validate rail + post pending hold
    API->>Sim: Submit transfer (eft | interac)
    Sim-->>API: Accepted (rail reference, pending)
    API-->>UI: 201 Transfer created (pending)
    Note over Sim: Auto-settlement delay, or a Demo Controls trigger
    Sim->>API: Signed webhook: completed | returned | deposited | declined | expired
    API->>Ledger: Verify signature, dedupe, post final or reversal entry
    API-->>Sim: 200 OK
```

Book transfers settle immediately on the local ledger and skip the pending hold. EFT and Interac transfers hold funds in pending until a signed simulator webhook confirms settlement (`completed` or Interac `deposited`) or triggers a compensating reversal (CPA `returned`, or Interac `declined`, `expired`, or `cancelled`).

## Engineering invariants

| Invariant | Rule | Enforcement |
| --- | --- | --- |
| Integer cents only | All monetary amounts are stored and computed as integer CAD cents (`amountCents: number`). No floating-point arithmetic. | Enforced in `.cursor/rules/` and unit tests |
| Zero-sum ledger | Every ledger transaction must balance (`totalDebits === totalCredits`) and entries are append-only (corrections use reversals). | Enforced in domain service and DB transaction |
| Idempotent writes | Duplicate `Idempotency-Key` calls and duplicate webhook `X-Event-ID` deliveries are no-ops that return the original outcome. | Enforced by unique DB constraints and tests |
| Signed webhooks only | `/api/webhooks/rail` accepts only webhooks with a valid `X-Signature`; the simulator signing secret comes from environment variables. | Enforced by signature tests, including invalid-signature cases |
| Framework-agnostic domain | Ledger, rail validation, and state machine live in `src/domain/` and `src/services/` with zero Next.js imports. | Enforced in `.cursor/rules/` and PR review |
| Clean-room boundary | No Neo Financial code, schemas, credentials, or internal terminology anywhere in the repo or Jira project. | Verified before every commit and PR |

These invariants double as our starter `.cursor/rules/` and automated PR review checklist so every agent-generated diff is checked against real payments correctness rules.

## Agentic delivery workflow

Implementation and verification are split across separate agents so no single agent grades its own homework.

1. **Ticket intake (Jira via Atlassian MCP)**  
   Each feature starts as a scoped Jira ticket tied to `FR-1`–`FR-5` with testable Given/When/Then acceptance criteria, rail rules, and ledger invariants.

2. **Implementing Cloud Agent (Plan + Build + Unit Tests)**  
   Reads the Jira ticket, `docs/PRD.md`, `docs/SPEC.md`, and `.cursor/rules/`, produces a file-level plan, implements the change, runs unit/integration tests against the local simulator, and opens a PR.

3. **Independent QA / Verification Agent (Fresh Context)**  
   A separate agent with no shared build context reads only the Jira acceptance criteria, PRD/spec, and PR branch. It maps every acceptance criterion to a named integration or Playwright E2E test, runs adversarial edge cases (duplicate `Idempotency-Key`, replayed/out-of-order webhooks, invalid signatures, invalid `ca_cpa` routing or CPA transaction codes, Interac debit, Interac decline/expiry), and posts an AC-to-evidence traceability table (`AC → Test → Pass/Fail → Evidence`) on the PR and Jira ticket, blocking sign-off if any AC is uncovered or failing.

4. **Automated PR Review (`.cursor/rules` + Bugbot)**  
   Automated diff review checks every changed file against our payments invariants (integer CAD cents, zero-sum ledger, idempotency, signed webhooks, framework-agnostic domain, clean-room boundary).

5. **Deterministic CI Gate and Human Sign-Off**  
   GitHub Actions enforces TypeScript typecheck, unit/integration tests, and Playwright E2E using the local simulator, and a human reviewer verifies the QA agent's AC-to-evidence table and UI traces before merge.

## Out of scope for V1

- User authentication, RBAC, KYC/AML onboarding, and sanctions screening.
- Multi-currency FX and cross-border corridors.
- Real payment provider or bank connectivity; the `RailGateway` port keeps this pluggable for later.
- Interac Request Money, Autodeposit registration, and security-question answer checking.
- Push-to-card and stablecoin rails (deferred to V2).
- CPA Standard 005 file generation and automated bank-statement reconciliation breaks.
- Production banking connectivity, PCI scope, or deployment hardening beyond demo readiness.

## 5-day build plan

1. **Day 1 — Foundation, rules, and double-entry ledger**  
   Bootstrap the Next.js (TypeScript) repo, commit `docs/PRD.md`, `docs/SPEC.md`, and `.cursor/rules/`, set up the PostgreSQL CAD schema with Drizzle `pg-core` and `BIGINT` cents, and ship the append-only double-entry ledger with derived available/pending CAD balances and unit tests.

2. **Day 2 — RailGateway port, local simulator, Book transfers, and Canadian EFT**  
   Define the `RailGateway` port and `LocalCanadianRailSimulator`, add `ca_cpa` routing, account number, and CPA transaction code validation, EFT credit/debit origination with pending holds, internal Book transfers, and `Idempotency-Key` enforcement.

3. **Day 3 — Interac e-Transfer and rail polymorphism**  
   Add `interac` credit origination by recipient email or mobile, Autodeposit vs. security-question delivery, and integration tests covering invalid routing, missing CPA codes, Interac debits, and duplicate submissions.

4. **Day 4 — Signed webhooks, settlement, CPA returns, and Interac outcomes**  
   Build `/api/webhooks/rail` with HMAC-SHA-256 signature verification, `X-Event-ID` deduplication, `pending → completed` settlement, CPA `returned` (`901`/`902`/`903`) and Interac `declined`/`expired`/`cancelled` compensating reversals, plus `/api/simulator/events` triggers and out-of-order replay tests.

5. **Day 5 — Next.js UI, Demo Controls, and leadership demo polish**  
   Ship the accounts overview, rail-aware payment form, transfer status feed, ledger explorer, and the Demo Controls / fault-injection panel (settlement, CPA returns, Interac deposit/decline/expiry, duplicate webhooks, out-of-order events, invalid signatures); rehearse the end-to-end CAD walkthrough and capture AI workflow metrics for the Neo leadership demo.

## Definition of done

Recorded status as of Dec 26, 2026 (pre-build).

- [ ] Originate a CAD Canadian EFT credit and debit through the local simulator with `ca_cpa` routing, account number, and CPA transaction code. *(EFT)*
- [ ] Originate a CAD Interac e-Transfer credit using recipient email or mobile, and show Autodeposit and security-question paths. *(Interac)*
- [ ] Execute an internal Book transfer with immediate posted CAD ledger balances. *(Book)*
- [ ] Prove duplicate `Idempotency-Key` requests and duplicate webhook deliveries never double-post ledger entries. *(Safety)*
- [ ] Trigger a CPA return (`901`, `902`, or `903`) from Demo Controls and verify compensating reversal entries restore the available CAD balance. *(Returns)*
- [ ] Trigger Interac decline and expiry from Demo Controls and verify the hold is released. *(Interac)*
- [ ] Reject an invalid webhook signature and show duplicate and out-of-order deliveries leave balances correct. *(Webhooks)*
- [ ] Demonstrate end-to-end agentic workflow (Jira ticket → Cloud Agent Plan/Build/Unit Tests → Independent QA Agent AC traceability & E2E validation → `.cursor/rules` + Bugbot PR review → CI green & human sign-off) with clean-room public repo. *(AI Demo)*

## References

- [CPA Standard 005 (EFT file standard)](https://www.payments.ca/sites/default/files/standard005eng.pdf) — Payments Canada
- [CPA transaction codes](https://www.td.com/ca/en/commercial-banking/wbb/help/wbweftcpacodes) — TD Commercial Banking
- [Canadian EFT return codes](https://www.kapcharge.com/customer-hub/eft-return-codes-ca) — Kapcharge Resource Centre
