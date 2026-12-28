-- Custom fields + issue types (Step 7d).
CREATE TYPE "CustomFieldType" AS ENUM ('text', 'number', 'date', 'select', 'multi_select', 'user', 'checkbox', 'url');

CREATE TABLE "project_issue_types" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "icon" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "project_issue_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "project_issue_types_project_id_name_key" ON "project_issue_types"("project_id", "name");

CREATE TABLE "custom_fields" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "issue_type_id" UUID,
    "name" TEXT NOT NULL,
    "type" "CustomFieldType" NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "required" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "custom_fields_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "custom_fields_project_id_name_key" ON "custom_fields"("project_id", "name");

ALTER TABLE "issues"
    ADD COLUMN "issue_type_id" UUID,
    ADD COLUMN "custom_values" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "project_issue_types" ADD CONSTRAINT "project_issue_types_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_issue_type_id_fkey"
    FOREIGN KEY ("issue_type_id") REFERENCES "project_issue_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_issue_type_id_fkey"
    FOREIGN KEY ("issue_type_id") REFERENCES "project_issue_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill preset issue types for existing projects (bug/story/task).
INSERT INTO "project_issue_types" ("id", "project_id", "name", "icon", "created_at", "updated_at")
SELECT gen_random_uuid(), p."id", t.name, t.icon, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "projects" p
CROSS JOIN (VALUES ('Bug', 'bug'), ('Story', 'story'), ('Task', 'task')) AS t(name, icon)
WHERE NOT EXISTS (
    SELECT 1 FROM "project_issue_types" x WHERE x."project_id" = p."id" AND x."name" = t.name
);
