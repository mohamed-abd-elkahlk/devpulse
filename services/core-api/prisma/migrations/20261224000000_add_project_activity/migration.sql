-- Persistent activity/audit log (storage + logging layer, Phase A slice 1).
-- One row per meaningful mutation; written inside the same transaction as the
-- change itself, so the log can never diverge from committed state. Rows are
-- deleted with their project (activity about a deleted project is meaningless);
-- subject rows (issues/comments) may vanish while the activity row remains.
CREATE TABLE "project_activity" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "actor_id" UUID,
    "type" TEXT NOT NULL,
    "subject_type" TEXT,
    "subject_id" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_activity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "project_activity_project_id_created_at_id_idx"
    ON "project_activity"("project_id", "created_at", "id");

ALTER TABLE "project_activity" ADD CONSTRAINT "project_activity_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "project_activity" ADD CONSTRAINT "project_activity_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
