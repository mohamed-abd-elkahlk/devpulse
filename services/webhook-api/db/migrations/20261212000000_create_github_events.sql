-- github_events: owned by webhook-api (plain SQL migrations, CONTRACTS §5).
CREATE TABLE IF NOT EXISTS github_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  raw_body text NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'failed')),
  reason text,
  error text,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS github_events_received_idx ON github_events (received_at DESC, id DESC);
