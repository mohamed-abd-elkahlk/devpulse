-- Plugins (saved-for-later backlog #6): manifests, HMAC secrets, scoped tokens; event delivery reuses webhook subscriptions.
CREATE TABLE "plugins" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "manifest" JSONB NOT NULL DEFAULT '{}',
    "webhook_url" TEXT,
    "secret" TEXT NOT NULL,
    "events" JSONB NOT NULL DEFAULT '[]',
    "permissions" JSONB NOT NULL DEFAULT '[]',
    "panels" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "subscription_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "plugins_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "plugins_project_id_name_key" ON "plugins"("project_id", "name");
CREATE UNIQUE INDEX "plugins_subscription_id_key" ON "plugins"("subscription_id");

CREATE TABLE "plugin_tokens" (
    "id" UUID NOT NULL,
    "plugin_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "expires_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,
    "last_used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plugin_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "plugin_tokens_token_hash_key" ON "plugin_tokens"("token_hash");

ALTER TABLE "plugins" ADD CONSTRAINT "plugins_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plugins" ADD CONSTRAINT "plugins_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plugins" ADD CONSTRAINT "plugins_subscription_id_fkey"
    FOREIGN KEY ("subscription_id") REFERENCES "webhook_subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "plugin_tokens" ADD CONSTRAINT "plugin_tokens_plugin_id_fkey"
    FOREIGN KEY ("plugin_id") REFERENCES "plugins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plugin_tokens" ADD CONSTRAINT "plugin_tokens_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
