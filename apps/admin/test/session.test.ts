import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../src/lib/server/session.js";

const SECRET = "test-session-secret-at-least-32-chars!!";

describe("admin session tokens", () => {
  it("round-trips a signed session", () => {
    const token = signSession("admin", SECRET);
    expect(verifySession(token, SECRET)?.sub).toBe("admin");
  });

  it("round-trips role + adminId claims and rejects bogus roles", () => {
    const token = signSession("olga", SECRET, undefined, { role: "operator", adminId: "adm-1" });
    const claims = verifySession(token, SECRET);
    expect(claims).toMatchObject({ sub: "olga", role: "operator", adminId: "adm-1" });
    // Forged role escalation fails the signature check.
    const [head, , sig] = token.split(".") as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ sub: "olga", role: "platform_admin", adminId: "adm-1", exp: 9999999999, jti: "x" }),
    ).toString("base64url");
    expect(verifySession(`${head}.${forged}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects tampered, wrong-secret, malformed and expired tokens", () => {
    const token = signSession("admin", SECRET);
    const [head, , sig] = token.split(".") as [string, string, string];
    const forgedBody = Buffer.from(
      JSON.stringify({ sub: "mallory", exp: 9999999999, jti: "x" }),
    ).toString("base64url");
    expect(verifySession(`${head}.${forgedBody}.${sig}`, SECRET)).toBeNull();
    expect(verifySession(token, "other-secret-other-secret-123456")).toBeNull();
    expect(verifySession("garbage", SECRET)).toBeNull();
    expect(verifySession("", SECRET)).toBeNull();

    const expired = signSession("admin", SECRET, -10);
    expect(verifySession(expired, SECRET)).toBeNull();
  });
});
