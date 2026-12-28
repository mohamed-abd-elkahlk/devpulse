import { describe, expect, it } from "vitest";
import {
  signAccessToken,
  signWsTicket,
  verifyAccessToken,
  verifyWsTicket,
} from "../src/auth/jwt.js";

const SECRET = "test-secret-at-least-32-chars-long!!";

describe("HS256 JWT", () => {
  it("round-trips an access token with pinned claims", () => {
    const token = signAccessToken("user-1", SECRET);
    const claims = verifyAccessToken(token, SECRET);
    expect(claims.sub).toBe("user-1");
    expect(claims.aud).toBe("core-api");
    expect(claims.typ).toBe("access");
    expect((claims as unknown as Record<string, unknown>).email).toBeUndefined();
  });

  it("rejects a tampered payload", () => {
    const token = signAccessToken("user-1", SECRET);
    const [h, , s] = token.split(".") as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ sub: "admin", iss: "core-api", aud: "core-api", typ: "access", jti: "x", iat: 1, exp: 9999999999 }),
    ).toString("base64url");
    expect(() => verifyAccessToken(`${h}.${forged}.${s}`, SECRET)).toThrow();
  });

  it("rejects alg=none and wrong secret", () => {
    const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ sub: "user-1", iss: "core-api", aud: "core-api", typ: "access", jti: "x", iat: 1, exp: 9999999999 }),
    ).toString("base64url");
    expect(() => verifyAccessToken(`${noneHeader}.${payload}.`, SECRET)).toThrow();
    const token = signAccessToken("user-1", SECRET);
    expect(() => verifyAccessToken(token, "other-secret-other-secret-123456")).toThrow();
  });

  it("rejects expired tokens", () => {
    const token = signAccessToken("user-1", SECRET, -10);
    expect(() => verifyAccessToken(token, SECRET)).toThrow(/exp|expired/i);
  });

  it("a ws-ticket is not an access token (aud separation)", () => {
    const ticket = signWsTicket("user-1", SECRET);
    expect(verifyWsTicket(ticket, SECRET).aud).toBe("ws-service");
    expect(() => verifyAccessToken(ticket, SECRET)).toThrow();
  });
});
