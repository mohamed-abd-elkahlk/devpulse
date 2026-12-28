-- Parity leftovers (Step 7m): issue keys, votes, threads, archive,
-- components/versions, revisions, share links, workspace invites/activity, avatars.
ALTER TABLE "projects"
    ADD COLUMN "key_prefix" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "archived_at" TIMESTAMPTZ,
    ADD COLUMN "terminology" TEXT NOT NULL DEFAULT 'issue';

-- Backfill key prefixes from project names (initials, A-Z only, max 4 chars).
UPDATE "projects" SET "key_prefix" = sub.prefix FROM (
    SELECT "id",
           COALESCE(NULLIF(
               (SELECT string_agg(upper(substr(w, 1, 1)), '')
                FROM unnest(regexp_split_to_array(upper("name"), '[^A-Z0-9]+')) AS w
                WHERE w <> ''),
               ''), 'PRJ') AS prefix
    FROM "projects"
) sub
WHERE "projects"."id" = sub."id" AND "projects"."key_prefix" = '';

ALTER TABLE "issues"
    ADD COLUMN "issue_key" TEXT,
    ADD COLUMN "component_id" UUID,
    ADD COLUMN "version_id" UUID,
    ADD COLUMN "affected_version_ids" JSONB NOT NULL DEFAULT '[]';
CREATE INDEX "issues_project_id_issue_key_idx" ON "issues"("project_id", "issue_key");

ALTER TABLE "comments" ADD COLUMN "parent_id" UUID;
CREATE INDEX "comments_parent_id_idx" ON "comments"("parent_id");

ALTER TABLE "users" ADD COLUMN "avatar_key" TEXT;

ALTER TABLE "invitations"
    ALTER COLUMN "project_id" DROP NOT NULL,
    ADD COLUMN "workspace_id" UUID;
CREATE UNIQUE INDEX "invitations_workspace_id_email_key" ON "invitations"("workspace_id", "email");

CREATE TABLE "components" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "components_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "components_project_id_name_key" ON "components"("project_id", "name");

CREATE TABLE "versions" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "release_date" TIMESTAMPTZ,
    "released_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "versions_project_id_name_key" ON "versions"("project_id", "name");

CREATE TABLE "issue_votes" (
    "issue_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "issue_votes_pkey" PRIMARY KEY ("issue_id", "user_id")
);

CREATE TABLE "issue_revisions" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "editor_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "issue_revisions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "issue_revisions_issue_id_created_at_id_idx" ON "issue_revisions"("issue_id", "created_at", "id");

CREATE TABLE "share_links" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "issue_id" UUID,
    "page_id" UUID,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "share_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "share_links_token_hash_key" ON "share_links"("token_hash");

CREATE TABLE "workspace_activity" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "actor_id" UUID,
    "type" TEXT NOT NULL,
    "subject_type" TEXT,
    "subject_id" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workspace_activity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "workspace_activity_workspace_id_created_at_id_idx" ON "workspace_activity"("workspace_id", "created_at", "id");

ALTER TABLE "components" ADD CONSTRAINT "components_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "versions" ADD CONSTRAINT "versions_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_component_id_fkey"
    FOREIGN KEY ("component_id") REFERENCES "components"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "issues" ADD CONSTRAINT "issues_version_id_fkey"
    FOREIGN KEY ("version_id") REFERENCES "versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_votes" ADD CONSTRAINT "issue_votes_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_votes" ADD CONSTRAINT "issue_votes_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_revisions" ADD CONSTRAINT "issue_revisions_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_revisions" ADD CONSTRAINT "issue_revisions_editor_id_fkey"
    FOREIGN KEY ("editor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_page_id_fkey"
    FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workspace_activity" ADD CONSTRAINT "workspace_activity_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workspace_activity" ADD CONSTRAINT "workspace_activity_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
