# Bugbot review rules

Review every diff against these money and architecture invariants.

## Money
- Store and compute amounts as integer CAD cents (`amountCents`). Persist cents as PostgreSQL `BIGINT`.
- Never use floats, `parseFloat`, `toFixed` for math, or `REAL` / `FLOAT` / `DOUBLE PRECISION` columns.

## Ledger
- `ledger_transactions` and `ledger_entries` are append-only. Never `UPDATE` or `DELETE` them; correct with reversal transactions.
- Every ledger transaction balances within each layer: `sum(debits) === sum(credits)` for `posted`, `pending_out`, and `pending_in`.
- Derive balances from ledger entries only. No stored balance columns.
- Outgoing EFT and Interac credits reduce `availableCents` immediately through a `pending_out` hold.
- Release a hold exactly once (`UNIQUE (transfer_id, kind)` plus a row lock). Concurrent cancel must not double-release.

## Funds checks and idempotency
- Funds checks must hold a `FOR UPDATE` lock in the same DB transaction as the transfer insert and hold/post.
- Reserve `Idempotency-Key` with a unique insert before any ledger write or `RailGateway.submit`.
- Same key + same request hash returns the stored response with no new ledger entries or simulator submission.
- Same key + different request hash returns 409 `IDEMPOTENCY_KEY_REUSED`.

## Architecture
- Keep `src/domain/` and `src/services/` framework-agnostic: no Next.js, React, database driver, or HTTP client imports.
- Reach rails only through the `RailGateway` port.
- Never commit secrets. Keep `.env*` out of git.
