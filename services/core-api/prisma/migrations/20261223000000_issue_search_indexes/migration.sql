-- Issue text search (Step 5 scaling): the `q` filter uses ILIKE '%term%'
-- substring matching, which cannot use a btree. Trigram GIN indexes let
-- Postgres find candidate rows by trigram instead of scanning the project.
-- Measured on devpulse_test with 10,000 issues (after ANALYZE): q='49 lorem'
-- went from ~79ms (project bitmap scan + filter) to ~1.3ms (trigram bitmap).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS issues_title_trgm_idx
  ON issues USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS issues_description_trgm_idx
  ON issues USING gin (description gin_trgm_ops);
