-- Workspace layer (Step 6): teams above projects, per-project visibility.
CREATE TYPE "WorkspaceRole" AS ENUM ('owner', 'admin', 'member');
CREATE TYPE "ProjectVisibility" AS ENUM ('private', 'workspace');

CREATE TABLE "workspaces" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workspace_members" (
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "WorkspaceRole" NOT NULL DEFAULT 'member',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("workspace_id", "user_id")
);
CREATE INDEX "workspace_members_user_id_idx" ON "workspace_members"("user_id");

-- Existing projects stay unscoped (workspace_id NULL) and private.
ALTER TABLE "projects"
    ADD COLUMN "workspace_id" UUID,
    ADD COLUMN "visibility" "ProjectVisibility" NOT NULL DEFAULT 'private',
    ADD COLUMN "workspace_default_role" "Role" NOT NULL DEFAULT 'member';
CREATE INDEX "projects_workspace_id_idx" ON "projects"("workspace_id");

ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;
