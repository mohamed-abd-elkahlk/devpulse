import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { z } from "zod";
import { API_TOKEN_SCOPES, DIGEST_FREQUENCIES, USER_STATUSES } from "@devpulse/shared-types";
import {
  acceptInvitation,
  findValidInvitation,
  normalizeEmail,
} from "../../auth/invitations.js";
import { signAccessToken, signWsTicket } from "../../auth/jwt.js";
import { getRequestId } from "../../lib/correlation.js";
import { hashPassword, verifyPassword } from "../../auth/passwords.js";
import {
  issueRefreshToken,
  revokeTokenFamilyByRaw,
  rotateRefreshToken,
} from "../../auth/refresh.js";
import type { Config } from "../../config.js";
import {
  ApiError,
  conflict,
  forbidden,
  rateLimited,
  unauthorized,
  validationError,
} from "../../lib/errors.js";
import type { RateLimiterLike } from "../../lib/rateLimit.js";
import { enqueueSendEmail } from "../../lib/jobs.js";
import { serializeMember, serializeUser } from "../../lib/serialize.js";
import { touchPresence } from "../../storage/presence.js";
import type { ObjectStorage } from "../../storage/objectStorage.js";
import { sniffContentType } from "../attachments/routes.js";
import { parseBody } from "../../lib/validate.js";
import { makeAuthenticate } from "../../plugins/authenticate.js";

export interface AuthDeps {
  prisma: PrismaClient;
  config: Config;
  rateLimiter: RateLimiterLike;
  rateLimitEnabled: boolean;
  storage?: ObjectStorage;
}

const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(12).max(128),
});
const registerSchema = credentialsSchema.extend({
  name: z.string().min(1).max(100),
  inviteToken: z.string().min(1).max(512).optional(),
});
const profileSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    title: z.string().max(100).nullable().optional(),
    timezone: z.string().min(1).max(64).optional(),
    status: z.enum(USER_STATUSES).optional(),
    notificationPrefs: z
      .object({
        assigned: z.boolean().optional(),
        commented: z.boolean().optional(),
        mentioned: z.boolean().optional(),
        status_changed: z.boolean().optional(),
        updated: z.boolean().optional(),
        digest: z.enum(DIGEST_FREQUENCIES).optional(),
        quietStart: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "quietStart must be HH:MM")
          .nullable()
          .optional(),
        quietEnd: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "quietEnd must be HH:MM")
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const REFRESH_COOKIE = "dp_refresh";
const REFRESH_PATH = "/api/v1/auth";

function setRefreshCookie(reply: import("fastify").FastifyReply, raw: string, secure: boolean): void {
  reply.setCookie(REFRESH_COOKIE, raw, {
    httpOnly: true,
    path: REFRESH_PATH,
    sameSite: "lax",
    secure,
    maxAge: 7 * 24 * 60 * 60,
  });
}

function requireSameOrigin(req: import("fastify").FastifyRequest, config: Config): void {
  const origin = req.headers.origin;
  if (origin && origin !== config.webOrigin) throw forbidden("Bad origin");
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const { prisma, config } = deps;
  const authenticate = makeAuthenticate(config.jwtSecret);
  const secure = process.env.NODE_ENV === "production";

  const checkLimit = async (key: string, limit: number): Promise<void> => {
    if (!deps.rateLimitEnabled) return;
    if (!(await deps.rateLimiter.check(key, limit, 60_000))) throw rateLimited();
  };

  app.post("/api/v1/auth/register", async (req, reply) => {
    const body = parseBody(registerSchema, req.body);
    await checkLimit(`register:${req.ip}`, 5);
    const email = normalizeEmail(body.email);
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw conflict("Email already registered");
    const passwordHash = await hashPassword(body.password);

    const user = body.inviteToken
      ? await prisma.$transaction(async (tx) => {
          const invitation = await findValidInvitation(tx, body.inviteToken as string, email);
          if (!invitation) throw unauthorized("Invalid or expired invitation");
          const created = await tx.user.create({
            data: { email, name: body.name, passwordHash },
          });
          await acceptInvitation(tx, invitation, created.id);
          return created;
        })
      : await prisma.user.create({ data: { email, name: body.name, passwordHash } });

    const issued = await issueRefreshToken(prisma, user.id);
    setRefreshCookie(reply, issued.raw, secure);
    return reply.status(201).send({
      user: serializeUser(user),
      accessToken: signAccessToken(user.id, config.jwtSecret),
    });
  });

  app.post("/api/v1/auth/login", async (req, reply) => {
    const body = parseBody(credentialsSchema, req.body);
    await checkLimit(`login:${req.ip}:${body.email}`, 5);
    const user = await prisma.user.findUnique({ where: { email: normalizeEmail(body.email) } });
    const passwordOk = user
      ? await verifyPassword(user.passwordHash, body.password)
      : await verifyPassword("$argon2id$v=19$m=19456,t=2,p=1$ZHVtbXlzYWx0ZHVtbXk$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", body.password).catch(() => false);
    if (!user || !passwordOk) throw unauthorized("Invalid credentials");
    const issued = await issueRefreshToken(prisma, user.id);
    setRefreshCookie(reply, issued.raw, secure);
    return reply.send({
      user: serializeUser(user),
      accessToken: signAccessToken(user.id, config.jwtSecret),
    });
  });

  /* ---------- Email OTP login (Step 7i) ---------- */

  const OTP_TTL_MS = 10 * 60_000;
  const OTP_MAX_ATTEMPTS = 5;
  const hashValue = (v: string) => createHash("sha256").update(v).digest("hex");

  app.post("/api/v1/auth/otp/request", async (req, reply) => {
    const body = parseBody(
      z.object({ email: z.string().email().max(254) }).strict(),
      req.body,
    );
    const email = normalizeEmail(body.email);
    await checkLimit(`otp-request:${req.ip}:${email}`, 5);
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      const code = String(randomInt(100_000, 1_000_000));
      const codeHash = hashValue(code);
      await prisma.$transaction(async (tx) => {
        const otp = await tx.emailOtp.create({
          data: { userId: user.id, email, codeHash, expiresAt: new Date(Date.now() + OTP_TTL_MS) },
        });
        await enqueueSendEmail(tx, {
          to: email,
          subject: "Your DevPulse sign-in code",
          body: `Your DevPulse sign-in code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
          dedupeKey: `send_email:otp:${otp.id}:${codeHash.slice(0, 12)}`,
        });
      });
    }
    // Uniform response whether or not the account exists (no enumeration).
    return reply.send({ sent: true });
  });

  app.post("/api/v1/auth/otp/verify", async (req, reply) => {
    const body = parseBody(
      z.object({ email: z.string().email().max(254), code: z.string().regex(/^\d{6}$/) }).strict(),
      req.body,
    );
    const email = normalizeEmail(body.email);
    await checkLimit(`otp-verify:${req.ip}:${email}`, 10);
    const row = await prisma.emailOtp.findFirst({
      where: { email, consumedAt: null },
      orderBy: [{ createdAt: "desc" }],
    });
    const invalid = () => unauthorized("Invalid or expired code");
    if (!row || row.expiresAt.getTime() < Date.now() || row.attempts >= OTP_MAX_ATTEMPTS) {
      throw invalid();
    }
    const candidate = Buffer.from(hashValue(body.code), "hex");
    const expected = Buffer.from(row.codeHash, "hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      await prisma.emailOtp.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      throw invalid();
    }
    const consumed = await prisma.$transaction(async (tx) => {
      const updated = await tx.emailOtp.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      return updated.count > 0;
    });
    if (!consumed) throw invalid();
    const user = await prisma.user.findUnique({ where: { id: row.userId } });
    if (!user) throw invalid();
    const issued = await issueRefreshToken(prisma, user.id);
    setRefreshCookie(reply, issued.raw, secure);
    return reply.send({
      user: serializeUser(user),
      accessToken: signAccessToken(user.id, config.jwtSecret),
    });
  });

  /* ---------- OAuth (GitHub/Google, config-gated) ---------- */

  type OAuthProvider = "github" | "google";
  const oauthFail = (reply: import("fastify").FastifyReply, code: string) =>
    reply.redirect(`${config.webOrigin}/login?error=${code}`);

  const oauthConfig = (provider: string) =>
    provider === "github" ? config.oauth.github : provider === "google" ? config.oauth.google : undefined;

  const redirectUriFor = (provider: OAuthProvider) =>
    `${config.corePublicUrl}/api/v1/auth/oauth/${provider}/callback`;

  app.get<{ Params: { provider: string } }>(
    "/api/v1/auth/oauth/:provider/start",
    async (req, reply) => {
      const provider = req.params.provider;
      const cfg = oauthConfig(provider);
      if ((provider !== "github" && provider !== "google") || !cfg) {
        return oauthFail(reply, "oauth_unavailable");
      }
      const inviteToken =
        typeof (req.query as { inviteToken?: unknown }).inviteToken === "string"
          ? ((req.query as { inviteToken: string }).inviteToken)
          : undefined;
      const state = randomBytes(24).toString("hex");
      await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date() } } });
      await prisma.oAuthState.create({
        data: {
          stateHash: hashValue(state),
          provider,
          inviteToken: inviteToken ?? null,
          expiresAt: new Date(Date.now() + 10 * 60_000),
        },
      });
      const params = new URLSearchParams({
        client_id: cfg.clientId,
        redirect_uri: redirectUriFor(provider as OAuthProvider),
        state,
      });
      const url =
        provider === "github"
          ? `https://github.com/login/oauth/authorize?${params.toString()}&scope=${encodeURIComponent("read:user user:email")}`
          : `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}&response_type=code&scope=${encodeURIComponent("openid email profile")}`;
      return reply.redirect(url);
    },
  );

  app.get<{ Params: { provider: string } }>(
    "/api/v1/auth/oauth/:provider/callback",
    async (req, reply) => {
      const provider = req.params.provider;
      const cfg = oauthConfig(provider);
      const query = req.query as { code?: string; state?: string };
      if ((provider !== "github" && provider !== "google") || !cfg || !query.code || !query.state) {
        return oauthFail(reply, "oauth_failed");
      }
      const stateRow = await prisma.oAuthState.findUnique({
        where: { stateHash: hashValue(query.state) },
      });
      if (!stateRow || stateRow.provider !== provider || stateRow.expiresAt.getTime() < Date.now()) {
        return oauthFail(reply, "oauth_failed");
      }
      await prisma.oAuthState.delete({ where: { id: stateRow.id } });

      let email: string | null = null;
      let name: string | null = null;
      let providerUserId: string | null = null;
      try {
        const tokenRes = await fetch(
          provider === "github"
            ? "https://github.com/login/oauth/access_token"
            : "https://oauth2.googleapis.com/token",
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({
              client_id: cfg.clientId,
              client_secret: cfg.clientSecret,
              code: query.code,
              redirect_uri: redirectUriFor(provider as OAuthProvider),
              ...(provider === "google" ? { grant_type: "authorization_code" } : {}),
            }),
            signal: AbortSignal.timeout(10_000),
          },
        );
        const tokenBody = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
        if (!tokenRes.ok || !tokenBody?.access_token) return oauthFail(reply, "oauth_failed");
        const authHeaders = { authorization: `Bearer ${tokenBody.access_token}` };
        if (provider === "github") {
          const meRes = await fetch("https://api.github.com/user", { headers: authHeaders, signal: AbortSignal.timeout(10_000) });
          const me = (await meRes.json().catch(() => null)) as { id?: number; name?: string | null; email?: string | null } | null;
          if (!meRes.ok || !me?.id) return oauthFail(reply, "oauth_failed");
          providerUserId = String(me.id);
          name = me.name ?? null;
          email = me.email ?? null;
          if (!email) {
            const emailsRes = await fetch("https://api.github.com/user/emails", { headers: authHeaders, signal: AbortSignal.timeout(10_000) });
            const emails = (await emailsRes.json().catch(() => [])) as Array<{ email: string; primary: boolean; verified: boolean }>;
            const chosen = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
            email = chosen?.email ?? null;
          }
        } else {
          const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: authHeaders, signal: AbortSignal.timeout(10_000) });
          const info = (await infoRes.json().catch(() => null)) as { sub?: string; email?: string; email_verified?: boolean; name?: string } | null;
          if (!infoRes.ok || !info?.sub || !info.email || info.email_verified !== true) {
            return oauthFail(reply, "oauth_failed");
          }
          providerUserId = info.sub;
          email = info.email;
          name = info.name ?? null;
        }
      } catch {
        return oauthFail(reply, "oauth_failed");
      }
      if (!providerUserId || !email) return oauthFail(reply, "oauth_failed");
      email = normalizeEmail(email);

      const resolvedUserId = await prisma.$transaction(async (tx) => {
        const identity = await tx.oAuthIdentity.findUnique({
          where: { provider_providerUserId: { provider, providerUserId: providerUserId! } },
        });
        if (identity) return identity.userId;
        const existingUser = await tx.user.findUnique({ where: { email } });
        if (existingUser) {
          await tx.oAuthIdentity.create({
            data: { userId: existingUser.id, provider, providerUserId: providerUserId! },
          });
          return existingUser.id;
        }
        if (stateRow.inviteToken) {
          await findValidInvitation(tx, stateRow.inviteToken, email);
        }
        const created = await tx.user.create({
          data: {
            email,
            name: name ?? email.split("@")[0] ?? "User",
            passwordHash: await hashPassword(randomBytes(32).toString("hex")),
          },
        });
        await tx.oAuthIdentity.create({
          data: { userId: created.id, provider, providerUserId: providerUserId! },
        });
        if (stateRow.inviteToken) {
          const invitation = await findValidInvitation(tx, stateRow.inviteToken, email);
          if (!invitation) throw new Error("invite_invalid");
          await acceptInvitation(tx, invitation, created.id);
        }
        return created.id;
      }).catch(() => null);
      if (!resolvedUserId) return oauthFail(reply, "oauth_failed");

      const user = await prisma.user.findUnique({ where: { id: resolvedUserId } });
      if (!user) return oauthFail(reply, "oauth_failed");
      const issued = await issueRefreshToken(prisma, user.id);
      setRefreshCookie(reply, issued.raw, secure);
      return reply.redirect(`${config.webOrigin}/`);
    },
  );

  app.post("/api/v1/auth/refresh", async (req, reply) => {
    requireSameOrigin(req, config);
    const raw = req.cookies[REFRESH_COOKIE];
    if (!raw) throw unauthorized("Missing refresh token");
    const fingerprint = createHash("sha256").update(raw).digest("hex").slice(0, 16);
    await checkLimit(`refresh:${req.ip}:${fingerprint}`, 30);
    const { userId, issued } = await rotateRefreshToken(prisma, raw);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw unauthorized("Invalid refresh token");
    setRefreshCookie(reply, issued.raw, secure);
    return reply.send({
      user: serializeUser(user),
      accessToken: signAccessToken(user.id, config.jwtSecret),
    });
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    requireSameOrigin(req, config);
    const raw = req.cookies[REFRESH_COOKIE];
    if (raw) await revokeTokenFamilyByRaw(prisma, raw);
    reply.clearCookie(REFRESH_COOKIE, { path: REFRESH_PATH });
    return reply.status(204).send();
  });

  app.post(
    "/api/v1/auth/ws-ticket",
    { preHandler: authenticate },
    async (req, reply) => {
      requireSameOrigin(req, config);
      // Ticket issuance precedes every WS (re)connect: presence evidence.
      await touchPresence(prisma, req.userId);
      return reply.send({ ticket: signWsTicket(req.userId, config.jwtSecret, getRequestId()), expiresAt: new Date(Date.now() + 60_000).toISOString() });
    },
  );

  app.post(
    "/api/v1/invitations/accept",
    { preHandler: authenticate },
    async (req, reply) => {
      requireSameOrigin(req, config);
      const body = parseBody(
        z.object({ token: z.string().min(1).max(512) }).strict(),
        req.body,
      );
      const user = await prisma.user.findUnique({ where: { id: req.userId } });
      if (!user) throw unauthorized("Invalid access token");
      const accepted = await prisma.$transaction(async (tx) => {
        const invitation = await findValidInvitation(tx, body.token, user.email);
        if (!invitation) throw unauthorized("Invalid or expired invitation");
        return acceptInvitation(tx, invitation, user.id);
      });
      if (accepted.kind === "workspace") {
        const m = accepted.member;
        return reply.send({
          kind: "workspace",
          workspaceId: m.workspaceId,
          userId: m.userId,
          role: m.role,
          createdAt: m.createdAt.toISOString(),
        });
      }
      return reply.send(serializeMember(accepted.member));
    },
  );

  /** Own-profile update (title/timezone/availability). Timezone is validated
   *  against the runtime IANA database; empty-string title clears to null. */
  app.patch("/api/v1/me/profile", { preHandler: authenticate }, async (req, reply) => {
    const body = parseBody(profileSchema, req.body);
    if (body.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: body.timezone });
      } catch {
        throw validationError("Invalid timezone");
      }
    }
    let mergedPrefs: Record<string, unknown> | undefined;
    if (body.notificationPrefs !== undefined) {
      const current = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { notificationPrefs: true },
      });
      mergedPrefs = {
        ...((current?.notificationPrefs as Record<string, unknown> | null) ?? {}),
        ...body.notificationPrefs,
      };
    }
    const user = await prisma.user.update({
      where: { id: req.userId },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.title !== undefined ? { title: body.title === "" ? null : body.title } : {}),
        ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(mergedPrefs !== undefined
          ? { notificationPrefs: mergedPrefs as import("../../generated/prisma/client.js").Prisma.InputJsonValue }
          : {}),
      },
    });
    return reply.send(serializeUser(user));
  });

  /* ---------- Avatar (Step 7m) ---------- */

  const AVATAR_TYPES: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
  };

  app.post("/api/v1/me/avatar", { preHandler: authenticate }, async (req, reply) => {
    requireSameOrigin(req, config);
    if (!deps.storage) {
      return reply.status(500).send({ error: { code: "INTERNAL", message: "Attachment storage not configured" } });
    }
    const fileReq = req as unknown as {
      file: () => Promise<{ toBuffer: () => Promise<Buffer>; mimetype: string } | undefined>;
    };
    const file = await fileReq.file().catch(() => undefined);
    if (!file) throw validationError("file is required");
    const buffer = await file.toBuffer();
    if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
      throw validationError("Avatar must be between 1 byte and 2MB");
    }
    const detected = sniffContentType(buffer);
    const ext = detected ? AVATAR_TYPES[detected] : undefined;
    if (!detected || !ext) throw validationError("Avatar must be a PNG, JPEG, GIF, or WebP image");
    const key = `avatars/${req.userId}/${randomBytes(8).toString("hex")}.${ext}`;
    await deps.storage.put(key, buffer, detected);
    const previous = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { avatarKey: true },
    });
    const user = await prisma.user.update({
      where: { id: req.userId },
      data: { avatarKey: key },
    });
    if (previous?.avatarKey && previous.avatarKey !== key) {
      await deps.storage.delete(previous.avatarKey).catch(() => undefined);
    }
    return reply.send(serializeUser(user));
  });

  app.get<{ Params: { id: string } }>(
    "/api/v1/users/:id/avatar",
    { preHandler: authenticate },
    async (req, reply) => {
      if (!deps.storage) {
        return reply.status(500).send({ error: { code: "INTERNAL", message: "Attachment storage not configured" } });
      }
      const user = await prisma.user.findUnique({
        where: { id: req.params.id },
        select: { avatarKey: true },
      });
      if (!user?.avatarKey) throw new ApiError("NOT_FOUND", "Avatar not found");
      const body = await deps.storage.get(user.avatarKey).catch(() => null);
      if (!body) throw new ApiError("NOT_FOUND", "Avatar not found");
      const ext = user.avatarKey.split(".").pop() ?? "";
      const contentType =
        ext === "png" ? "image/png" : ext === "jpg" ? "image/jpeg" : ext === "gif" ? "image/gif" : "image/webp";
      return reply
        .header("content-type", contentType)
        .header("cache-control", "private, max-age=3600")
        .send(body);
    },
  );

  /* ---------- Personal API tokens (Step 7h) ---------- */

  const serializeToken = (t: {
    id: string; name: string; scope: string; expiresAt: Date | null;
    lastUsedAt: Date | null; revokedAt: Date | null; createdAt: Date;
  }) => ({
    id: t.id,
    name: t.name,
    scope: t.scope,
    expiresAt: t.expiresAt?.toISOString() ?? null,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    revokedAt: t.revokedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  });

  app.post(
    "/api/v1/me/tokens",
    { preHandler: authenticate },
    async (req, reply) => {
      requireSameOrigin(req, config);
      const body = parseBody(
        z
          .object({
            name: z.string().min(1).max(100),
            scope: z.enum(API_TOKEN_SCOPES).default("read"),
            expiresInDays: z.number().int().min(1).max(365).optional(),
          })
          .strict(),
        req.body,
      );
      const raw = `dp_pat_${randomBytes(32).toString("base64url")}`;
      const created = await prisma.apiToken.create({
        data: {
          userId: req.userId,
          name: body.name,
          scope: body.scope,
          tokenHash: createHash("sha256").update(raw).digest("hex"),
          expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000) : null,
        },
      });
      // The raw token is returned exactly once, at creation.
      return reply.status(201).send({ ...serializeToken(created), token: raw });
    },
  );

  app.get("/api/v1/me/tokens", { preHandler: authenticate }, async (req, reply) => {
    const tokens = await prisma.apiToken.findMany({
      where: { userId: req.userId },
      orderBy: [{ createdAt: "desc" }],
    });
    return reply.send({ items: tokens.map(serializeToken) });
  });

  app.delete<{ Params: { id: string } }>(
    "/api/v1/me/tokens/:id",
    { preHandler: authenticate },
    async (req, reply) => {
      requireSameOrigin(req, config);
      const existing = await prisma.apiToken.findFirst({
        where: { id: req.params.id, userId: req.userId },
      });
      if (!existing) throw new ApiError("NOT_FOUND", "Token not found");
      await prisma.apiToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
      return reply.status(204).send();
    },
  );

  app.get("/api/v1/me", { preHandler: authenticate }, async (req, reply) => {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) throw new ApiError("UNAUTHORIZED", "Invalid access token");
    return reply.send(serializeUser(user));
  });
}
