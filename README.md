# Canadian Payment Rails POC

Clean-room public proof of concept for Canadian payment rails in CAD: Canadian EFT, Interac e-Transfer, and Book transfers, backed by an append-only double-entry ledger and a local signed-webhook rail simulator.

V1 runs entirely in this repository. There is no external sandbox, provider account, or API key. The only secret is a local webhook signing secret shared between the simulator and `/api/webhooks/rail`.

## What this repo demonstrates

- **CAD integer cents** for every amount, stored as PostgreSQL `BIGINT`, with no floating-point money math.
- **PostgreSQL + Drizzle `pg-core`** as the V1 database, with Docker Compose for local development and a Postgres service container in CI.
- **Append-only double-entry ledger** whose available and pending balances are derived from ledger entries, never stored as a mutable `balance` column.
- **Rail-aware origination** for `eft` (`ca_cpa` routing, account number, CPA transaction code), `interac` (credit only, email or mobile), and `book` (internal account pair).
- **Strict idempotency** via `Idempotency-Key` on transfer requests and `X-Event-ID` on webhooks.
- **Signed webhooks** (hex HMAC-SHA-256 in `X-Signature`) that settle, return, decline, expire, or cancel pending transfers and post compensating reversals when needed.
- **`RailGateway` port** so `LocalCanadianRailSimulator` can later be swapped for a real Canadian payment provider without changing the ledger or state machine.

## Specs and rules

| Document | Purpose |
| --- | --- |
| [`docs/PRD.md`](docs/PRD.md) | V1 product requirements, rails, FR-1 through FR-5, 5-day plan, and definition of done |
| [`docs/SPEC.md`](docs/SPEC.md) | Architecture, schema, ledger math, API contracts, simulator design, and webhook state machine |
| [`.cursor/rules/`](.cursor/rules/) | Always-on Cursor rules for architecture, ledger invariants, Canadian rails and webhooks, and QA evidence |

The four rule files are:

- [`.cursor/rules/00-architecture-and-repo.mdc`](.cursor/rules/00-architecture-and-repo.mdc)
- [`.cursor/rules/10-double-entry-ledger.mdc`](.cursor/rules/10-double-entry-ledger.mdc)
- [`.cursor/rules/20-canadian-rails-and-webhooks.mdc`](.cursor/rules/20-canadian-rails-and-webhooks.mdc)
- [`.cursor/rules/30-testing-and-qa-evidence.mdc`](.cursor/rules/30-testing-and-qa-evidence.mdc)

## Agentic delivery workflow

Implementation and verification stay on separate agents so no single agent grades its own homework.

1. **Ticket intake** — Each feature starts as a scoped Jira ticket tied to FR-1–FR-5, with Given/When/Then acceptance criteria, rail rules, and ledger invariants.
2. **Implementing Cloud Agent** — Reads the ticket, `docs/PRD.md`, `docs/SPEC.md`, and `.cursor/rules/`, plans the change, implements it, runs tests against the local simulator, and opens a PR.
3. **Independent QA / Verification Agent** — Fresh context. Maps every acceptance criterion to a named integration or Playwright test, runs adversarial edge cases, and posts an `AC → Test → Pass/Fail → Evidence` table on the PR and Jira ticket.
4. **Automated PR review** — Diff review against `.cursor/rules` and Bugbot checks integer CAD cents, zero-sum ledger, idempotency, signed webhooks, framework-agnostic domain, and the clean-room boundary.
5. **CI gate and human sign-off** — GitHub Actions runs typecheck, unit/integration tests, and Playwright E2E on the local simulator. A human reviewer checks the QA evidence before merge.

## Local development

1. Copy `.env.example` to `.env` and set `DATABASE_URL` (local Docker Compose uses `postgresql://rails:rails@localhost:5432/rails`).
2. Start PostgreSQL: `docker compose up -d`.
3. Install, migrate, and seed:

```bash
npm install
npm run db:setup
```

4. Run the app with `npm run dev`. Day 3 exposes `GET /api/accounts`, `GET /api/ledger`, `POST /api/transfers`, and `POST /api/transfers/:id/cancel`.

Useful checks:

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
npm run build
npm run test:e2e
```

Unset simulator delay variables use non-zero defaults: `SIM_EFT_SETTLE_DELAY_MS=5000`, `SIM_INTERAC_AUTODEPOSIT_DELAY_MS=5000`, and `SIM_INTERAC_EXPIRY_MS=300000`. Tests set the Interac delays to `0`.

## Status

Day 1 (KAN-5 / FR-1) adds the Next.js + PostgreSQL foundation, append-only double-entry ledger, derived CAD balances, and the accounts/ledger read APIs. Day 2 (KAN-6 / FR-2, FR-3) adds the `RailGateway` port, `LocalCanadianRailSimulator`, Canadian EFT and Book origination, and `Idempotency-Key` enforcement. Day 3 (KAN-7 / FR-2, FR-3) adds Interac e-Transfer credit origination by email or mobile, Autodeposit vs. security-question delivery, and cancel of a pending Interac transfer. Signed webhooks and demo UI land in later tickets.

## License

[MIT](LICENSE)
