/** Wire shapes for the Rust ws-service (CONTRACTS §4). */

export interface DomainEventLike {
  type?: string;
  projectId?: string;
  payload?: {
    issueId?: string;
    commentId?: string;
    changes?: unknown;
  };
}

export type ServerMessage =
  | { type: "event"; event: DomainEventLike }
  | { type: "presence"; projectId: string; userId: string; online: boolean }
  | { type: "typing"; projectId: string; userId: string; issueId?: string }
  | { type: "viewing"; projectId: string; userId: string; issueId?: string }
  | { type: "resync" }
  | { type: "subscribed"; projectId: string }
  | { type: "error"; code: string; message: string }
  | { type: "unknown"; raw: string };

export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export type SocketCtor = new (url: string) => SocketLike;

export interface ProjectEventsOptions {
  baseUrl: string;
  projectId: string;
  fetchTicket: () => Promise<string>;
  onMessage: (message: ServerMessage) => void;
  random?: () => number;
  WebSocketImpl?: SocketCtor;
}
