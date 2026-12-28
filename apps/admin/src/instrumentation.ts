/**
 * Next.js instrumentation (server-only): logs admin server startup through
 * the Pino server logger so the admin service appears in the central logs
 * (logs/admin.log → log-service) alongside the other services.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logger } = await import("./lib/server/logger.js");
  logger.info({ event: "admin_server_start" }, "admin server started");
}
