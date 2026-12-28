/**
 * Next.js instrumentation (server-only): logs web server startup through
 * the Pino server logger so the web service appears in the central logs
 * (logs/web.log → log-service) alongside the other services.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logger } = await import("./lib/server/logger.js");
  logger.info({ event: "web_server_start" }, "web server started");
}
