CREATE TRIGGER ledger_transactions_no_truncate
BEFORE TRUNCATE ON ledger_transactions
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_ledger_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_truncate
BEFORE TRUNCATE ON ledger_entries
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_ledger_mutation();
