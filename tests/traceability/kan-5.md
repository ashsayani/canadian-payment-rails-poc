# KAN-5 traceability (Day 1 / FR-1)

| AC | FR | Test | Result | Evidence |
| --- | --- | --- | --- | --- |
| AC-1.1 | FR-1 | `tests/unit/architecture.test.ts` — AC-1.1 keeps PRD, SPEC, and Cursor rules | Pass | required docs and `.cursor/rules/*.mdc` exist; typecheck, lint, unit, and integration commands pass |
| AC-1.2 | FR-1 | `tests/unit/money.test.ts` and `tests/unit/ledger.test.ts` — money guard rejects fractional, zero, negative, NaN/Infinity, and `> MAX_SAFE_INTEGER` | Pass | domain throws `InvalidAmountError` |
| AC-1.2 | FR-1 | `tests/integration/schema.test.ts` — money columns are BIGINT and currency is CAD | Pass | `transfers.amount_cents` and `ledger_entries.amount_cents` are `bigint` |
| AC-1.3 | FR-1 | `tests/unit/ledger.test.ts` — unbalanced posted/pending_out/pending_in rejected | Pass | `UnbalancedLedgerError` |
| AC-1.3 | FR-1 | `tests/integration/ledger-posting.test.ts` — balanced opening writes atomically; unbalanced writes nothing | Pass | row counts unchanged on rejection |
| AC-1.3 | FR-1 | `tests/integration/schema.test.ts` — UPDATE/DELETE/TRUNCATE rejected by trigger | Pass | PostgreSQL: `ledger tables are append-only` |
| AC-1.3 | FR-1 | `tests/integration/ledger-posting.test.ts` — direct repository unbalanced post writes nothing | Pass | `UnbalancedLedgerError` and unchanged row counts |
| AC-1.4 | FR-1 | `tests/unit/ledger.test.ts` and `tests/integration/accounts-api.test.ts` — derived balances including non-zero `pending_in` | Pass | `pendingInCents > 0` and `availableCents = postedCents − pendingOutCents` |
| AC-1.4 | FR-1 | `tests/integration/schema.test.ts` — no mutable `balance` column | Pass | only `accounts.normal_balance` exists |
| AC-1.5 | FR-1 | `tests/unit/architecture.test.ts` — no `next` imports; empty `.env.example` | Pass | source search and empty placeholder values |
