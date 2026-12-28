-- Member profiles (ROADMAP Step 6 slice 3a): job title, timezone,
-- availability status. Defaults keep every existing user valid.
CREATE TYPE "UserStatus" AS ENUM ('available', 'busy', 'away', 'focus');

ALTER TABLE "users"
    ADD COLUMN "title" TEXT,
    ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC',
    ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'available';
