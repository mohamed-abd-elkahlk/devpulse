import type { FastifyRequest } from "fastify";
import { verifyAccessToken } from "../auth/jwt.js";
import { unauthorized } from "../lib/errors.js";

declare module "fastify" {
  interface FastifyRequest {
    userId: string;
  }
}

/**
 * Why this works (learning piece — auth middleware):
 * Every protected route runs this single preHandler: it extracts the Bearer
 * token and delegates ALL cryptography to verifyAccessToken (pinned HS256,
 * aud/typ checks — see auth/jwt.ts). Centralizing means no route can forget
 * auth, and a verification weakening breaks jwt.test.ts + the matrix tests,
 * not one forgotten endpoint. Authorization (membership) is separate and
 * lives in lib/authz.ts — authentication ≠ authorization.
 */
export function makeAuthenticate(secret: string) {
  return async function authenticate(req: FastifyRequest): Promise<void> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) throw unauthorized("Missing access token");
    const token = header.slice("Bearer ".length).trim();
    try {
      const claims = verifyAccessToken(token, secret);
      req.userId = claims.sub;
    } catch {
      throw unauthorized("Invalid access token");
    }
  };
}
