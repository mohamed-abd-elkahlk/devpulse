-- Cycles + milestones (Step 7c).
CREATE TABLE "cycles" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "start_date" TIMESTAMPTZ NOT NULL,
    "end_date" TIMESTAMPTZ NOT NULL,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "cycles_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "cycles_project_id_start_date_idx" ON "cycles"("project_id", "start_date");

CREATE TABLE "milestones" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "due_date" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "milestones_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "milestones_project_id_due_date_idx" ON "milestones"("project_id", "due_date");

ALTER TABLE "issues"
    ADD COLUMN "cycle_id" UUID,
    ADD COLUMN "milestone_id" UUID;
CREATE INDEX "issues_cycle_id_idx" ON "issues"("cycle_id");
CREATE INDEX "issues_milestone_id_idx" ON "issues"("milestone_id");

ALTER TABLE "cycles" ADD CONSTRAINT "cycles_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_cycle_id_fkey"
    FOREIGN KEY ("cycle_id") REFERENCES "cycles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_milestone_id_fkey"
    FOREIGN KEY ("milestone_id") REFERENCES "milestones"("id") ON DELETE SET NULL ON UPDATE CASCADE;
