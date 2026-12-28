import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Why this works (learning piece — HMAC verification):
 * GitHub signs the EXACT raw request bytes. Verifying over parsed-then-
 * re-serialized JSON breaks on key order/whitespace — hmac.test.ts pins that
 * trap. The header must be `sha256=<hex>`; we length-guard before
 * timingSafeEqual (it throws on unequal lengths) so malformed/short
 * signatures reject cleanly instead of 500ing, and the comparison itself is
 * constant-time so the correct prefix doesn't leak through timing.
 */
export function verifySignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const hex = signatureHeader.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const provided = Buffer.from(hex, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
