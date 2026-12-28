import { randomUUID } from "node:crypto";
import { createLogger } from "../lib/logger.js";
import { getRequestId } from "../lib/correlation.js";

const logger = createLogger({ service: "core-api" });

/** Structural slice of a redis client — avoids coupling to its generic params. */
export interface PublishClient {
  readonly isReady: boolean;
  publish(channel: string, message: string): Promise<number>;
}

export const EVENTS_CHANNEL = "devpulse.events";

export type DomainEventType =
  | "issue.created"
  | "issue.updated"
  | "issue.deleted"
  | "comment.created";

export interface DomainEvent {
  id: string;
  version: 1;
  type: DomainEventType;
  projectId: string;
  actorId: string | null;
  /** Correlation id of the originating HTTP request, when published in one. */
  requestId?: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

export interface EventPublisher {
  publish(event: DomainEvent): Promise<void>;
}

export function makeEvent(
  type: DomainEventType,
  projectId: string,
  actorId: string | null,
  payload: Record<string, unknown>,
): DomainEvent {
  const requestId = getRequestId();
  return {
    id: randomUUID(),
    version: 1,
    type,
    projectId,
    actorId,
    ...(requestId ? { requestId } : {}),
    occurredAt: new Date().toISOString(),
    payload,
  };
}

export class RedisPublisher implements EventPublisher {
  constructor(private readonly client: PublishClient) {}

  async publish(event: DomainEvent): Promise<void> {
    if (!this.client.isReady) throw new Error("redis not ready");
    await this.client.publish(EVENTS_CHANNEL, JSON.stringify(event));
  }
}

/**
 * Best-effort by contract (CONTRACTS §2): a failed publish is logged and
 * counted, never thrown into the request path — the write already committed.
 */
export async function publishBestEffort(
  publisher: EventPublisher,
  event: DomainEvent,
): Promise<void> {
  try {
    await publisher.publish(event);
  } catch {
    logger.error("publish_failed", {
      eventId: event.id,
      type: event.type,
      projectId: event.projectId,
    });
  }
}
