import { ValidationFailedError } from "../errors";

/** Day 3 / KAN-7 owns Interac origination. Day 2 rejects it cleanly. */
export function rejectInteracUntilDay3(): never {
  throw new ValidationFailedError("Interac origination is not available until Day 3");
}
