-- Templates, recurring rules, automation rules (Step 7g).
CREATE TYPE "Recurrence" AS ENUM ('daily', 'weekdays', 'monthly');

CREATE TABLE "issue_templates" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "priority" "IssuePriority" NOT NULL DEFAULT 'none',
    "estimate" INTEGER,
    "issue_type_id" UUID,
    "label_ids" JSONB NOT NULL DEFAULT '[]',
    "custom_values" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "issue_templates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "issue_templates_project_id_name_key" ON "issue_templates"("project_id", "name");

CREATE TABLE "recurring_issue_rules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "priority" "IssuePriority" NOT NULL DEFAULT 'none',
    "estimate" INTEGER,
    "assignee_id" UUID,
    "issue_type_id" UUID,
    "label_ids" JSONB NOT NULL DEFAULT '[]',
    "custom_values" JSONB NOT NULL DEFAULT '{}',
    "recurrence" "Recurrence" NOT NULL,
    "time_of_day" TEXT NOT NULL DEFAULT '09:00',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ NOT NULL,
    "last_run_slot" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "recurring_issue_rules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "recurring_issue_rules_next_run_at_enabled_idx" ON "recurring_issue_rules"("next_run_at", "enabled");

CREATE TABLE "recurring_issue_runs" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "slot" TEXT NOT NULL,
    "issue_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recurring_issue_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "recurring_issue_runs_rule_id_slot_key" ON "recurring_issue_runs"("rule_id", "slot");

CREATE TABLE "automation_rules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "automation_runs" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "issue_id" UUID,
    "trigger" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "error" TEXT,
    "actions_applied" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "automation_runs_project_id_created_at_id_idx" ON "automation_runs"("project_id", "created_at", "id");

ALTER TABLE "issue_templates" ADD CONSTRAINT "issue_templates_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_templates" ADD CONSTRAINT "issue_templates_issue_type_id_fkey"
    FOREIGN KEY ("issue_type_id") REFERENCES "project_issue_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "issue_templates" ADD CONSTRAINT "issue_templates_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recurring_issue_rules" ADD CONSTRAINT "recurring_issue_rules_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recurring_issue_rules" ADD CONSTRAINT "recurring_issue_rules_issue_type_id_fkey"
    FOREIGN KEY ("issue_type_id") REFERENCES "project_issue_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "recurring_issue_rules" ADD CONSTRAINT "recurring_issue_rules_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "recurring_issue_runs" ADD CONSTRAINT "recurring_issue_runs_rule_id_fkey"
    FOREIGN KEY ("rule_id") REFERENCES "recurring_issue_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_rule_id_fkey"
    FOREIGN KEY ("rule_id") REFERENCES "automation_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
