-- Estimates, reviewers, sub-issues, typed links (Step 7b).
CREATE TYPE "IssueLinkType" AS ENUM ('blocks', 'relates', 'duplicates');

ALTER TABLE "issues"
    ADD COLUMN "estimate" INTEGER,
    ADD COLUMN "parent_id" UUID;

CREATE TABLE "issue_reviewers" (
    "issue_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "issue_reviewers_pkey" PRIMARY KEY ("issue_id", "user_id")
);
CREATE INDEX "issue_reviewers_user_id_idx" ON "issue_reviewers"("user_id");

CREATE TABLE "issue_links" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "linked_issue_id" UUID NOT NULL,
    "type" "IssueLinkType" NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "issue_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "issue_links_issue_id_linked_issue_id_type_key"
    ON "issue_links"("issue_id", "linked_issue_id", "type");
CREATE INDEX "issue_links_linked_issue_id_idx" ON "issue_links"("linked_issue_id");

ALTER TABLE "issues" ADD CONSTRAINT "issues_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "issues"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "issue_reviewers" ADD CONSTRAINT "issue_reviewers_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_reviewers" ADD CONSTRAINT "issue_reviewers_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_issue_id_fkey"
    FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_linked_issue_id_fkey"
    FOREIGN KEY ("linked_issue_id") REFERENCES "issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;
