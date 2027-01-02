import { timingSafeEqual } from "node:crypto";
import { signRailWebhook } from "./signer";

export function verifyRailSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!secret || !header || !/^[0-9a-f]{64}$/i.test(header)) {
    return false;
  }
  const expected = Buffer.from(signRailWebhook(rawBody, secret), "hex");
  const actual = Buffer.from(header, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
