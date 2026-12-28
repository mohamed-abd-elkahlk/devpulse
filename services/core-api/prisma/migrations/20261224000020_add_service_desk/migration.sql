-- Service desk (saved-for-later backlog #2): portal, request types, SLA fields.
CREATE TABLE "service_desks" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "public_signup" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "service_desks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "service_desks_project_id_key" ON "service_desks"("project_id");
CREATE UNIQUE INDEX "service_desks_slug_key" ON "service_desks"("slug");

CREATE TABLE "request_types" (
    "id" UUID NOT NULL,
    "desk_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "form_fields" JSONB NOT NULL DEFAULT '[]',
    "sla_minutes" INTEGER,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "request_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "request_types_desk_id_name_key" ON "request_types"("desk_id", "name");

CREATE TABLE "portal_messages" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "author_kind" TEXT NOT NULL,
    "author_name" TEXT NOT NULL,
    "author_email" TEXT,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "portal_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "portal_messages_issue_id_created_at_id_idx" ON "portal_messages"("issue_id", "created_at", "id");

ALTER TABLE "issues"
    ADD COLUMN "request_type_id" UUID,
    ADD COLUMN "customer_name" TEXT,
    ADD COLUMN "customer_email" TEXT,
    ADD COLUMN "sla_due_at" TIMESTAMPTZ,
    ADD COLUMN "sla_breached_at" TIMESTAMPTZ,
    ADD COLUMN "first_response_at" TIMESTAMPTZ,
    ADD COLUMN "portal_token_hash" TEXT;
CREATE INDEX "issues_request_type_id_idx" ON "issues"("request_type_id");

ALTER TABLE "comments" ADD COLUMN "internal" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "service_desks" ADD CONSTRAINT "service_desks_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "service_desks" ADD CONSTRAINT "service_desks_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "request_types" ADD CONSTRAINT "request_types_desk_id_fkey"
    FOREIGN KEY ("desk_id") REFERENCES "service_desks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "request_types" ADD CONSTRAINT "request_types_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_request_type_id_fkey"
    FOREIGN KEY ("request_type_id") REFERENCES "request_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
