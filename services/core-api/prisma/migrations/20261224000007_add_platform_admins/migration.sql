-- Platform-admin identities (slice 2b): per-person admin accounts for the
-- admin BFF (viewer/operator/platform_admin) + append-only audit trail.
-- Bootstrap: seed.ts creates the first platform_admin from
-- PLATFORM_ADMIN_USERNAME/PLATFORM_ADMIN_PASSWORD when set.
CREATE TYPE "PlatformAdminRole" AS ENUM ('viewer', 'operator', 'platform_admin');

CREATE TABLE "platform_admins" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "display_name" TEXT,
    "password_hash" TEXT NOT NULL,
    "role" "PlatformAdminRole" NOT NULL DEFAULT 'viewer',
    "disabled_at" TIMESTAMPTZ,
    "last_login_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "platform_admins_username_key" ON "platform_admins"("username");

CREATE TABLE "admin_audit_events" (
    "id" UUID NOT NULL,
    "actor_admin_id" UUID,
    "actor_username" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_audit_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_audit_events_created_at_id_idx" ON "admin_audit_events"("created_at", "id");
