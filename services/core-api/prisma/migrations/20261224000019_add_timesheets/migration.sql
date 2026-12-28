-- Timesheets (saved-for-later backlog #1): worklog entries + weekly lifecycle.
CREATE TABLE "worklogs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "minutes" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "worklogs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "worklogs_user_id_issue_id_date_key" ON "worklogs"("user_id", "issue_id", "date");
CREATE INDEX "worklogs_user_id_date_idx" ON "worklogs"("user_id", "date");

CREATE TABLE "timesheet_weeks" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "week_start" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "timesheet_weeks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "timesheet_weeks_user_id_week_start_key" ON "timesheet_weeks"("user_id", "week_start");

ALTER TABLE "worklogs" ADD CONSTRAINT "worklogs_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "worklogs" ADD CONSTRAINT "worklogs_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timesheet_weeks" ADD CONSTRAINT "timesheet_weeks_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timesheet_weeks" ADD CONSTRAINT "timesheet_weeks_reviewed_by_id_fkey"
    FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
