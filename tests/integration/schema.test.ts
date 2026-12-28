import { describe, expect, it } from "vitest";
import { getPool } from "@/infra/db/client";

const MONEY_COLUMNS = [
  { table: "transfers", column: "amount_cents" },
  { table: "ledger_entries", column: "amount_cents" },
];

describe("AC-1.2 schema money columns", () => {
  it("AC-1.2 stores every money column as BIGINT and constrains currency to CAD", async () => {
    const pool = getPool();
    for (const { table, column } of MONEY_COLUMNS) {
      const result = await pool.query<{ data_type: string }>(
        `SELECT data_type
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [table, column],
      );
      expect(result.rows[0]?.data_type).toBe("bigint");
    }

    const floats = await pool.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND data_type IN ('real', 'double precision', 'numeric', 'decimal')`,
    );
    expect(floats.rows).toEqual([]);

    const currencyChecks = await pool.query<{ conname: string }>(
      `SELECT conname
       FROM pg_constraint
       WHERE contype = 'c'
         AND pg_get_constraintdef(oid) ILIKE '%currency%CAD%'`,
    );
    expect(currencyChecks.rows.length).toBeGreaterThanOrEqual(3);
  });
});

describe("AC-1.4 no stored balance column", () => {
  it("AC-1.4 finds no mutable balance column on any table", async () => {
    const pool = getPool();
    const result = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND column_name ILIKE '%balance%'
         AND column_name <> 'normal_balance'`,
    );
    expect(result.rows).toEqual([]);
  });
});

describe("AC-1.3 append-only ledger triggers", () => {
  it("AC-1.3 rejects UPDATE and DELETE on ledger_transactions and ledger_entries", async () => {
    const pool = getPool();

    const txn = await pool.query<{ id: string }>(`SELECT id FROM ledger_transactions LIMIT 1`);
    const entry = await pool.query<{ id: string }>(`SELECT id FROM ledger_entries LIMIT 1`);
    expect(txn.rows[0]?.id).toBeTruthy();
    expect(entry.rows[0]?.id).toBeTruthy();

    await expect(
      pool.query(`UPDATE ledger_transactions SET description = 'mutated' WHERE id = $1`, [txn.rows[0]!.id]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query(`DELETE FROM ledger_transactions WHERE id = $1`, [txn.rows[0]!.id]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query(`UPDATE ledger_entries SET amount_cents = 1 WHERE id = $1`, [entry.rows[0]!.id]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM ledger_entries WHERE id = $1`, [entry.rows[0]!.id])).rejects.toThrow(
      /append-only/,
    );
  });

  it("AC-1.3 rejects TRUNCATE on ledger_entries and ledger_transactions", async () => {
    const pool = getPool();
    await expect(pool.query("TRUNCATE ledger_entries")).rejects.toThrow(/append-only/);
    await expect(pool.query("TRUNCATE ledger_transactions CASCADE")).rejects.toThrow(/append-only/);
  });
});
