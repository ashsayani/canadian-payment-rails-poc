import { ValidationFailedError } from "../errors";

export function assertDistinctBookAccounts(sourceAccountId: string, destinationAccountId: string): void {
  if (sourceAccountId === destinationAccountId) {
    throw new ValidationFailedError("book transfer accounts must differ");
  }
}
