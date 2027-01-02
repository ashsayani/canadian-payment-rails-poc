# KAN-8 traceability (Day 4 / FR-4)

| AC | FR | Test | Result | Evidence |
| --- | --- | --- | --- | --- |
| AC-4.1 | FR-4 | `tests/unit/webhook.test.ts` and `tests/integration/webhook-api.test.ts` — valid vs invalid `X-Signature` | Pass | 200 on valid signature; 401 `INVALID_SIGNATURE` with no webhook, ledger, or status writes |
| AC-4.2 | FR-4 | `tests/integration/webhook-api.test.ts` — EFT credit and debit `completed` | Pass | hold/`pending_in` released, settlement posted, derived CAD balances updated |
| AC-4.3 | FR-4 | `tests/integration/webhook-api.test.ts` — pending and completed CPA returns `901`/`902`/`903` | Pass | `return_code` stored; pending release or posted reversal restores available CAD |
| AC-4.4 | FR-4 | `tests/integration/webhook-api.test.ts` — Interac `deposited`/`declined`/`expired`/`cancelled` | Pass | deposited completes; other outcomes release the hold |
| AC-4.5 | FR-4 | `tests/integration/webhook-api.test.ts` — duplicate `X-Event-ID` | Pass | 200, no new ledger entries, second delivery recorded |
| AC-4.6 | FR-4 | `tests/unit/webhook.test.ts` and `tests/integration/webhook-api.test.ts` — returned before completed | Pass | late `completed` ignored; terminal state unchanged |
| AC-4.7 | FR-4 | `tests/integration/webhook-api.test.ts` — webhook before `rail_reference` | Pass | stored `unmatched`, reconciled once after the reference is saved |
| AC-4.8 | FR-4 | `tests/integration/webhook-api.test.ts` and `tests/e2e/smoke.spec.ts` — simulator trigger, disabled 404, book, malformed JSON | Pass | signed round trip listed with delivery attempts |
| AC-4.9 | FR-1 | `tests/integration/webhook-api.test.ts` — ledger invariants | Pass | zero-sum per layer; unique `(transfer_id, kind)` |
