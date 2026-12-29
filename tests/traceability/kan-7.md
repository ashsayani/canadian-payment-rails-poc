# KAN-7 traceability (Day 3 / FR-2, FR-3)

| AC | FR | Test | Result | Evidence |
| --- | --- | --- | --- | --- |
| AC-3.1 | FR-2 | `tests/integration/interac-api.test.ts` — Interac credit by email or mobile | Pass | 201 pending, pending_out hold against sys_interac_clearing, availableCents drop, one simulator railReference |
| AC-3.2 | FR-2 | `tests/integration/interac-api.test.ts` — autodeposit vs default security_question | Pass | interac_delivery_mode stored; deliver_at - created_at equals the configured delay |
| AC-3.3 | FR-2 | `tests/unit/rails.test.ts` and `tests/integration/interac-api.test.ts` — debit, contact, bank numbers, funds, 12-way overdraft | Pass | 400 / 422 with zero writes; 1×201 and 11×422 |
| AC-3.4 | FR-2 | `tests/integration/interac-api.test.ts` and Day 2 `tests/integration/transfers-api.test.ts` | Pass | EFT routing/CPA still 400; Book + EFT suite still passes |
| AC-3.5 | FR-3 | `tests/integration/interac-api.test.ts` — replay, reuse, simulator key | Pass | Idempotent-Replayed, 409 IDEMPOTENCY_KEY_REUSED, same railReference |
| AC-3.6 | FR-2 | `tests/integration/interac-api.test.ts` — cancel, non-pending, 12 concurrent cancels, late outcome, EFT/Book cancel | Pass | cancelled + hold released; 409 TRANSFER_NOT_PENDING / CANCEL_NOT_SUPPORTED_FOR_RAIL; late outcome is a no-op |
| AC-3.7 | FR-1 | `tests/integration/interac-api.test.ts` — ledger invariants after every scenario | Pass | zero-sum per transaction and layer; derived CAD balances match GET /api/accounts |
