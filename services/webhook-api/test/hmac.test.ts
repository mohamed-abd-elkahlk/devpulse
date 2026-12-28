import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifySignature } from "../src/lib/hmac.js";

const SECRET = "whsec-test-secret";
const sign = (body: Buffer, secret = SECRET): string =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("verifySignature", () => {
  const body = Buffer.from('{"action":"opened","issue":{"number":1}}');

  it("accepts a valid signature over the raw bytes", () => {
    expect(verifySignature(body, sign(body), SECRET)).toBe(true);
  });

  it("rejects a tampered body and a wrong secret", () => {
    expect(verifySignature(Buffer.from('{"action":"closed"}'), sign(body), SECRET)).toBe(false);
    expect(verifySignature(body, sign(body, "other-secret"), SECRET)).toBe(false);
  });

  it("rejects missing / malformed headers without throwing", () => {
    expect(verifySignature(body, undefined, SECRET)).toBe(false);
    expect(verifySignature(body, "", SECRET)).toBe(false);
    expect(verifySignature(body, "sha256=", SECRET)).toBe(false);
    expect(verifySignature(body, "abc123", SECRET)).toBe(false);
    expect(verifySignature(body, "sha1=deadbeef", SECRET)).toBe(false);
    // different-length signatures must not throw (timingSafeEqual guard)
    expect(verifySignature(body, `sha256=${"00".repeat(4)}`, SECRET)).toBe(false);
    expect(verifySignature(body, `sha256=${"zz".repeat(32)}`, SECRET)).toBe(false);
  });

  it("rejects a signature computed over re-serialized JSON (raw-body rule)", () => {
    const raw = Buffer.from('{ "b": 1,  "a": [1, 2, 3] }');
    const reserialized = Buffer.from(JSON.stringify(JSON.parse(raw.toString())));
    // Signature valid for the raw bytes, invalid for the re-serialized form:
    expect(verifySignature(raw, sign(raw), SECRET)).toBe(true);
    expect(verifySignature(reserialized, sign(raw), SECRET)).toBe(false);
  });
});
