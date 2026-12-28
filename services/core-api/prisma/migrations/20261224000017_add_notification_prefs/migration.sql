-- Notification preferences + digest tracking (Step 7l).
ALTER TABLE "users"
    ADD COLUMN "notification_prefs" JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN "last_digest_at" TIMESTAMPTZ;
