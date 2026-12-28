import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Why this works (learning piece — JWT):
 * - HS256 is PINNED: the verifier never negotiates `alg` from the token header,
 *   so `alg=none` and RS256→HS256 confusion attacks cannot downgrade us.
 * - Signatures are compared with timingSafeEqual (constant-time) AFTER a length
 *   guard, because timingSafeEqual throws on unequal lengths — and a naive `===`
 *   leaks the correct prefix through response timing.
 * - iss/aud/typ are all checked server-side: a WS ticket (aud=ws-service)
 *   presented as an access token (aud=core-api) is rejected even though the
 *   signature is valid. Breaking any one of these rules fails jwt.test.ts.
 * - No `email` claim: PII verifiers don't need; /me resolves by `sub`.
 * Known limitation: shared HS256 secret (documented in CONTRACTS §1);
 * RS256 is the upgrade path.
 */
export interface TokenClaims {
  sub: string;
  iss: string;
  aud: string;
  typ: string;
  jti: string;
  iat: number;
  exp: number;
}

const ISSUER = "core-api";
const ACCESS_TTL_SEC = 15 * 60;
const TICKET_TTL_SEC = 60;
const HEADER = { alg: "HS256", typ: "JWT" } as const;

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function sign(
  claims: Omit<TokenClaims, "iat" | "exp" | "jti">,
  secret: string,
  ttlSec: number,
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenClaims = {
    ...claims,
    jti: randomUUID(),
    iat: now,
    exp: now + ttlSec,
  };
  const head = b64url(JSON.stringify(HEADER));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function verify(token: string, secret: string, aud: string, typ: string): TokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [head, body, sig] = parts as [string, string, string];

  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as typeof header;
  } catch {
    throw new Error("malformed header");
  }
  if (header.alg !== "HS256") throw new Error("unexpected alg");

  const expected = createHmac("sha256", secret).update(`${head}.${body}`).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error("invalid signature");
  }

  let claims: TokenClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenClaims;
  } catch {
    throw new Error("malformed payload");
  }
  if (claims.iss !== ISSUER) throw new Error("invalid issuer");
  if (claims.aud !== aud) throw new Error("invalid audience");
  if (claims.typ !== typ) throw new Error("invalid token type");
  if (typeof claims.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error("token expired");
  }
  if (!claims.sub) throw new Error("missing sub");
  return claims;
}

export function signAccessToken(userId: string, secret: string, ttlSec = ACCESS_TTL_SEC): string {
  return sign({ sub: userId, iss: ISSUER, aud: "core-api", typ: "access" }, secret, ttlSec);
}

export function verifyAccessToken(token: string, secret: string): TokenClaims {
  return verify(token, secret, "core-api", "access");
}

export function signWsTicket(userId: string, secret: string, requestId?: string): string {
  // reqId carries the ws-ticket POST's correlation id into ws-service logs.
  return sign(
    { sub: userId, iss: ISSUER, aud: "ws-service", typ: "ws-ticket", ...(requestId ? { reqId: requestId } : {}) },
    secret,
    TICKET_TTL_SEC,
  );
}

export function verifyWsTicket(token: string, secret: string): TokenClaims {
  return verify(token, secret, "ws-service", "ws-ticket");
}
