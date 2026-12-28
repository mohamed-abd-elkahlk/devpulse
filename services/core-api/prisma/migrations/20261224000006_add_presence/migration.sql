-- Presence (Step 7): online status derived from users.last_seen_at freshness.
-- Heartbeats (WS ticket issuance, web presence ping, ws-service connect reports)
-- touch last_seen_at; online = seen within PRESENCE_WINDOW (90s, lib/presence.ts).
ALTER TABLE "users" ADD COLUMN "last_seen_at" TIMESTAMPTZ;

CREATE INDEX "users_last_seen_at_idx" ON "users"("last_seen_at");
