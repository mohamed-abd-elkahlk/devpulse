-- Planning fields (Step 6): issue priority + due date, project labels.
CREATE TYPE "IssuePriority" AS ENUM ('none', 'low', 'medium', 'high', 'urgent');

ALTER TABLE "issues"
    ADD COLUMN "priority" "IssuePriority" NOT NULL DEFAULT 'none',
    ADD COLUMN "due_date" TIMESTAMPTZ;

CREATE TABLE "labels" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#2563eb',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "labels_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "labels_project_id_name_key" ON "labels"("project_id", "name");

CREATE TABLE "issue_labels" (
    "issue_id" UUID NOT NULL,
    "label_id" UUID NOT NULL,
    CONSTRAINT "issue_labels_pkey" PRIMARY KEY ("issue_id", "label_id")
);
CREATE INDEX "issue_labels_label_id_idx" ON "issue_labels"("label_id");

ALTER TABLE "labels" ADD CONSTRAINT "labels_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_labels" ADD CONSTRAINT "issue_labels_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_labels" ADD CONSTRAINT "issue_labels_label_id_fkey"
    FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
