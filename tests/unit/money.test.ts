import { describe, expect, it } from "vitest";
import { InvalidAmountError } from "@/domain/errors";
import { assertPositiveCents, formatCad } from "@/domain/money";

describe("AC-1.2 integer CAD cents only", () => {
  it("AC-1.2 accepts a positive safe integer amount", () => {
    expect(assertPositiveCents(1)).toBe(1);
    expect(assertPositiveCents(4000)).toBe(4000);
    expect(assertPositiveCents(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("AC-1.2 rejects a fractional amount", () => {
    expect(() => assertPositiveCents(10.5)).toThrow(InvalidAmountError);
  });

  it("AC-1.2 rejects a zero amount", () => {
    expect(() => assertPositiveCents(0)).toThrow(InvalidAmountError);
  });

  it("AC-1.2 rejects a negative amount", () => {
    expect(() => assertPositiveCents(-1)).toThrow(InvalidAmountError);
  });

  it("AC-1.2 rejects NaN and Infinity", () => {
    expect(() => assertPositiveCents(Number.NaN)).toThrow(InvalidAmountError);
    expect(() => assertPositiveCents(Number.POSITIVE_INFINITY)).toThrow(InvalidAmountError);
    expect(() => assertPositiveCents(Number.NEGATIVE_INFINITY)).toThrow(InvalidAmountError);
  });

  it("AC-1.2 rejects amounts above Number.MAX_SAFE_INTEGER", () => {
    expect(() => assertPositiveCents(Number.MAX_SAFE_INTEGER + 1)).toThrow(InvalidAmountError);
  });

  it("formats CAD dollars from integer cents at the display edge", () => {
    expect(formatCad(4000)).toBe("$40.00 CAD");
    expect(formatCad(0)).toBe("$0.00 CAD");
  });
});
