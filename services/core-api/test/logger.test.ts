import { describe, expect, it } from "vitest";
import { createLogger } from "../src/lib/logger.js";

function capture(level: "debug" | "info" | "warn" | "error" = "info") {
  const lines: string[] = [];
  const logger = createLogger({
    service: "core-api",
    level,
    write: (line) => lines.push(line),
  });
  return { logger, lines, parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe("structured logger (logging layer)", () => {
  it("writes one JSON object per call with service, level and event", () => {
    const { logger, parsed } = capture();
    logger.info("publish_failed", { eventId: "e1", projectId: "p1" });
    const [row] = parsed();
    // Pino-backed logger: numeric level (30 = info) — log-service maps it back.
    expect(row).toMatchObject({
      service: "core-api", level: 30, event: "publish_failed", eventId: "e1", projectId: "p1",
    });
    expect(typeof row?.time).toBe("string");
    expect(Number.isNaN(new Date(row?.time as string).getTime())).toBe(false);
  });

  it("suppresses levels below the configured LOG_LEVEL", () => {
    const { logger, lines } = capture("info");
    logger.debug("chatty", {});
    logger.info("kept", {});
    logger.warn("also_kept", {});
    expect(lines).toHaveLength(2);
  });

  it("redacts secret-shaped fields at any depth (CONTRACTS §0)", () => {
    const { logger, parsed } = capture();
    logger.error("unhandled_error", {
      message: "boom",
      authorization: "Bearer abc",
      nested: { token: "jwt-value", password: "hunter2", "x-hub-signature-256": "sha256=x" },
      safe: "visible",
    });
    const [row] = parsed();
    expect(row?.authorization).toBe("[redacted]");
    const nested = row?.nested as Record<string, unknown>;
    expect(nested.token).toBe("[redacted]");
    expect(nested.password).toBe("[redacted]");
    expect(nested["x-hub-signature-256"]).toBe("[redacted]");
    expect(nested).toMatchObject({});
    expect(JSON.stringify(row)).not.toContain("jwt-value");
    expect(JSON.stringify(row)).not.toContain("hunter2");
  });

  it("keeps correlation ids (request_id/job_id/delivery_id) intact", () => {
    const { logger, parsed } = capture();
    logger.warn("slow", { request_id: "req-9", job_id: "job-1", delivery_id: "d-1" });
    expect(parsed()[0]).toMatchObject({ request_id: "req-9", job_id: "job-1", delivery_id: "d-1" });
  });
});
