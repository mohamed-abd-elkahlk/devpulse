-- Correlation (CONTRACTS §5/§7): request id of the inbound delivery, forwarded to core-api sync.
ALTER TABLE github_events ADD COLUMN IF NOT EXISTS request_id text;
