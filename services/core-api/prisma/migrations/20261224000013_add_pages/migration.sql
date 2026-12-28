-- Docs/pages (Step 7e): Markdown pages scoped to a project or workspace.
CREATE TYPE "PageScope" AS ENUM ('project', 'workspace');

CREATE TABLE "pages" (
    "id" UUID NOT NULL,
    "scope" "PageScope" NOT NULL,
    "project_id" UUID,
    "workspace_id" UUID,
    "parent_id" UUID,
    "title" TEXT NOT NULL,
    "body_md" TEXT NOT NULL DEFAULT '',
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "pages_project_id_parent_id_idx" ON "pages"("project_id", "parent_id");
CREATE INDEX "pages_workspace_id_parent_id_idx" ON "pages"("workspace_id", "parent_id");

CREATE TABLE "page_revisions" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "editor_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body_md" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "page_revisions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "page_revisions_page_id_created_at_id_idx" ON "page_revisions"("page_id", "created_at", "id");

CREATE TABLE "page_comments" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "mentions" TEXT[] NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "page_comments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "page_comments_page_id_created_at_id_idx" ON "page_comments"("page_id", "created_at", "id");

ALTER TABLE "pages" ADD CONSTRAINT "pages_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pages" ADD CONSTRAINT "pages_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pages" ADD CONSTRAINT "pages_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pages" ADD CONSTRAINT "pages_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_page_id_fkey"
    FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_editor_id_fkey"
    FOREIGN KEY ("editor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_page_id_fkey"
    FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "page_comments" ADD CONSTRAINT "page_comments_author_id_fkey"
    FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
