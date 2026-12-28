-- Project invitations: owner invites by email; only the SHA-256 hash of the
-- token is stored. One row per (project, email); re-inviting rotates the token.
CREATE TABLE IF NOT EXISTS invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  email text NOT NULL,
  role "Role" NOT NULL DEFAULT 'member',
  token_hash text NOT NULL UNIQUE,
  invited_by_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invitations_project_id_email_key UNIQUE (project_id, email)
);

CREATE INDEX IF NOT EXISTS invitations_project_id_expires_at_idx
  ON invitations (project_id, expires_at);
