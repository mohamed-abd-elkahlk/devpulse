import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";

export type { Prisma } from "../generated/prisma/client.js";

/** Any Prisma handle: the client, or a transaction client inside `$transaction`. */
export type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Prisma 7 requires a driver adapter (the Rust query engine is gone).
 * Central factory so every construction site (server, tests, seeds) goes
 * through @prisma/adapter-pg. The `pgbouncer` query param (needed by the
 * old Rust engine with the transaction pooler) is stripped: node-pg
 * connects to PgBouncer as a plain wire endpoint.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  const url = new URL(connectionString);
  url.searchParams.delete("pgbouncer");
  const adapter = new PrismaPg({ connectionString: url.toString() });
  return new PrismaClient({ adapter });
}
