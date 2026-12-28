# KAN-6 traceability (Day 2 / FR-2, FR-3)

| AC | FR | Test | Result | Evidence |
| --- | --- | --- | --- | --- |
| AC-2.1 | FR-2 | `tests/integration/transfers-api.test.ts` — AC-2.1 EFT credit origination | Pass | 201 pending, railReference, pending_out hold, availableCents drop, one simulator row |
| AC-2.2 | FR-2 | `tests/integration/transfers-api.test.ts` — AC-2.2 EFT debit origination | Pass | 201 pending, pending_in entry, pendingInCents rise, availableCents unchanged |
| AC-2.3 | FR-2 | `tests/unit/rails.test.ts` and `tests/integration/transfers-api.test.ts` — invalid routing, CPA code, account length | Pass | 400 with zero transfer/ledger/simulator writes |
| AC-2.4 | FR-2 | `tests/unit/rails.test.ts` and `tests/integration/transfers-api.test.ts` — amount, currency, funds, account, concurrent full-balance EFT and Book races | Pass | 400 / 422 INSUFFICIENT_FUNDS / 404 ACCOUNT_NOT_FOUND; concurrent full-balance races yield exactly one 201 and `availableCents >= 0` |
| AC-2.5 | FR-2 | `tests/unit/rails.test.ts` and `tests/integration/transfers-api.test.ts` — book transfer | Pass | 201 completed, posted balances, no simulator call; same-account/unknown rejected |
| AC-2.6 | FR-3 | `tests/integration/transfers-api.test.ts` — idempotency | Pass | missing key, replay header, omitted vs explicit CAD, invalid reuse 409, concurrent single hold |
| AC-2.7 | FR-2 | `tests/integration/transfers-api.test.ts` — simulator failure | Pass | 502 RAIL_SUBMIT_FAILED, hold released, transfer failed, balances restored |
| AC-2.8 | FR-1 | `tests/integration/transfers-api.test.ts` — ledger invariants after every scenario | Pass | zero-sum per transaction and layer; derived CAD balances match GET /api/accounts |
