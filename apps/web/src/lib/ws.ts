/**
 * Browser WebSocket client for the Rust ws-service (CONTRACTS §4).
 *
 * Why reconnect-with-fresh-ticket: tickets live 60s and are single-use, so a
 * long-lived connection cannot just reuse one URL; every (re)connect fetches a
 * new ticket via the authenticated API. Events are hints, not truth — every
 * event/resync triggers query invalidation + refetch, which is what makes the
 * best-effort pub/sub design correct (missed events heal on reconnect).
 */
export const WS_BASE_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:4200";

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

export function parseServerMessage(data: string): ServerMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    return { type: "unknown", raw: data };
  }
  if (typeof parsed !== "object" || parsed === null) return { type: "unknown", raw: data };
  const obj = parsed as Record<string, unknown>;
  switch (obj.type) {
    case "event":
      return { type: "event", event: (obj.event as DomainEventLike) ?? {} };
    case "presence":
      return {
        type: "presence",
        projectId: typeof obj.projectId === "string" ? obj.projectId : "",
        userId: typeof obj.userId === "string" ? obj.userId : "",
        online: obj.online === true,
      };
    case "typing":
    case "viewing":
      return {
        type: obj.type as "typing" | "viewing",
        projectId: typeof obj.projectId === "string" ? obj.projectId : "",
        userId: typeof obj.userId === "string" ? obj.userId : "",
        ...(typeof obj.issueId === "string" ? { issueId: obj.issueId } : {}),
      };
    case "resync":
      return { type: "resync" };
    case "subscribed":
      return {
        type: "subscribed",
        projectId: typeof obj.projectId === "string" ? obj.projectId : "",
      };
    case "error":
      return {
        type: "error",
        code: typeof obj.code === "string" ? obj.code : "INTERNAL",
        message: typeof obj.message === "string" ? obj.message : "error",
      };
    default:
      return { type: "unknown", raw: data };
  }
}

export function buildWsUrl(baseUrl: string, ticket: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/ws?ticket=${encodeURIComponent(ticket)}`;
}

export function backoffMs(attempt: number, rand: () => number = Math.random): number {
  const exponential = Math.min(5000, 250 * 2 ** Math.max(0, attempt));
  return exponential + Math.floor(rand() * 250);
}

interface SocketLike {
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

export class ProjectEventsConnection {
  private socket: SocketLike | null = null;
  private attempt = 0;
  private intentionalClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connecting = false;

  constructor(private readonly options: ProjectEventsOptions) {}

  connect(): void {
    this.intentionalClose = false;
    void this.open();
  }

  /** Best-effort typing hint for the subscribed room (dropped when offline). */
  sendTyping(projectId: string, issueId?: string): void {
    this.sendClientMessage("typing", projectId, issueId);
  }

  /** Best-effort "also viewing this issue" hint (Step 7m). */
  sendViewing(projectId: string, issueId?: string): void {
    this.sendClientMessage("viewing", projectId, issueId);
  }

  private sendClientMessage(kind: "typing" | "viewing", projectId: string, issueId?: string): void {
    try {
      this.socket?.send(
        JSON.stringify({ type: kind, projectId, requestId: crypto.randomUUID(), ...(issueId ? { issueId } : {}) }),
      );
    } catch {
      // socket closed mid-send; reconnect path owns recovery
    }
  }

  disconnect(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
  }

  private async open(): Promise<void> {
    if (this.connecting || this.intentionalClose) return;
    this.connecting = true;
    try {
      const ticket = await this.options.fetchTicket();
      if (this.intentionalClose) return;
      const Impl = this.options.WebSocketImpl ?? (WebSocket as unknown as SocketCtor);
      const socket = new Impl(buildWsUrl(this.options.baseUrl, ticket));
      this.socket = socket;
      socket.onopen = () => {
        this.attempt = 0;
        socket.send(JSON.stringify({ type: "subscribe", projectId: this.options.projectId, requestId: crypto.randomUUID() }));
      };
      socket.onmessage = (event) => {
        this.options.onMessage(parseServerMessage(event.data));
      };
      socket.onerror = () => {
        try {
          socket.close();
        } catch {
          // close handler drives reconnect
        }
      };
      socket.onclose = () => {
        if (this.socket === socket) this.socket = null;
        if (!this.intentionalClose) this.scheduleReconnect();
      };
    } catch {
      if (!this.intentionalClose) this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.intentionalClose) return;
    const delay = backoffMs(this.attempt, this.options.random);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, delay);
  }
}
