import type { Prisma, PrismaClient } from "@prisma/client";

/** Any Prisma handle: the client, or a transaction client inside `$transaction`. */
export type Db = PrismaClient | Prisma.TransactionClient;
