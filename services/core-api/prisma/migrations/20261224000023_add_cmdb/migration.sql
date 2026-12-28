-- CMDB/assets (saved-for-later backlog #5): types, assets, dependency graph, issue links.
CREATE TABLE "asset_types" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "schema" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "asset_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "asset_types_project_id_name_key" ON "asset_types"("project_id", "name");

CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "type_id" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "location" TEXT NOT NULL DEFAULT '',
    "serial_number" TEXT NOT NULL DEFAULT '',
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "assets_project_id_name_key" ON "assets"("project_id", "name");
CREATE INDEX "assets_project_id_status_idx" ON "assets"("project_id", "status");
CREATE INDEX "assets_project_id_type_id_idx" ON "assets"("project_id", "type_id");

CREATE TABLE "asset_dependencies" (
    "id" UUID NOT NULL,
    "from_asset_id" UUID NOT NULL,
    "to_asset_id" UUID NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'depends_on',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "asset_dependencies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "asset_dependencies_from_asset_id_to_asset_id_type_key" ON "asset_dependencies"("from_asset_id", "to_asset_id", "type");

CREATE TABLE "asset_issues" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'related',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "asset_issues_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "asset_issues_asset_id_issue_id_key" ON "asset_issues"("asset_id", "issue_id");

ALTER TABLE "asset_types" ADD CONSTRAINT "asset_types_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "asset_types" ADD CONSTRAINT "asset_types_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assets" ADD CONSTRAINT "assets_type_id_fkey"
    FOREIGN KEY ("type_id") REFERENCES "asset_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "asset_dependencies" ADD CONSTRAINT "asset_dependencies_from_asset_id_fkey"
    FOREIGN KEY ("from_asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "asset_dependencies" ADD CONSTRAINT "asset_dependencies_to_asset_id_fkey"
    FOREIGN KEY ("to_asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "asset_issues" ADD CONSTRAINT "asset_issues_asset_id_fkey"
    FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "asset_issues" ADD CONSTRAINT "asset_issues_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
