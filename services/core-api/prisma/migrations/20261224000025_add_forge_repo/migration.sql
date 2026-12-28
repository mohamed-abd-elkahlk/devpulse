-- Code hosting (backlog #7): forge (Forgejo/Gitea) repo link alongside the GitHub link.
ALTER TABLE "projects" ADD COLUMN "forge_repo_full_name" TEXT;
CREATE UNIQUE INDEX "projects_forge_repo_full_name_key" ON "projects"("forge_repo_full_name");
