import "dotenv/config";
import { defineConfig } from "prisma/config";

// Placeholder only so `prisma generate`/`validate` can load the config
// without a database present; real commands (migrate deploy, tests,
// Docker CMD) always inject DATABASE_URL explicitly.
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://devpulse:devpulse@localhost:5432/devpulse";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: databaseUrl,
  },
});
