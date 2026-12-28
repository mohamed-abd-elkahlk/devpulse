import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  buildWsUrl,
  parseServerMessage,
  ProjectEventsConnection,
  type SocketCtor,
} from "../src/lib/ws.js";

class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed = false;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
  serverOpen(): void {
    this.onopen?.();
  }
  serverSend(data: string): void {
    this.onmessage?.({ data });
  }
  serverClose(): void {
    this.onclose?.();
  }
}

afterEach(() => {
  vi.useRealTimers();
  FakeSocket.instances = [];
});

describe("pure helpers", () => {
  it("builds the ticketed ws url", () => {
    expect(buildWsUrl("ws://localhost:4200", "abc")).toBe("ws://localhost:4200/ws?ticket=abc");
    expect(buildWsUrl("ws://localhost:4200/", "a b")).toContain("a%20b");
  });

  it("backs off exponentially with a cap", () => {
    expect(backoffMs(0, () => 0)).toBe(250);
    expect(backoffMs(1, () => 0)).toBe(500);
    expect(backoffMs(2, () => 0.5)).toBe(1125);
    expect(backoffMs(20, () => 0)).toBe(5000);
  });

  it("parses presence frames", () => {
    expect(
      parseServerMessage(
        JSON.stringify({ type: "presence", projectId: "p1", userId: "u1", online: true }),
      ),
    ).toEqual({ type: "presence", projectId: "p1", userId: "u1", online: true });
    expect(
      parseServerMessage(
        JSON.stringify({ type: "presence", projectId: "p1", userId: "u1", online: false }),
      ),
    ).toEqual({ type: "presence", projectId: "p1", userId: "u1", online: false });
  });

  it("parses typing frames", () => {
    expect(
      parseServerMessage(
        JSON.stringify({ type: "typing", projectId: "p1", userId: "u1", issueId: "i1" }),
      ),
    ).toEqual({ type: "typing", projectId: "p1", userId: "u1", issueId: "i1" });
  });

  it("parses server messages and tolerates garbage", () => {
    expect(parseServerMessage(JSON.stringify({ type: "resync" }))).toEqual({ type: "resync" });
    expect(parseServerMessage("not json").type).toBe("unknown");
    expect(parseServerMessage(JSON.stringify({ nope: 1 })).type).toBe("unknown");
  });
});

describe("ProjectEventsConnection", () => {
  it("fetches a fresh ticket per connect, subscribes on open, forwards events, reconnects after close", async () => {
    vi.useFakeTimers();
    let ticketSeq = 0;
    const received: string[] = [];
    const conn = new ProjectEventsConnection({
      baseUrl: "ws://localhost:4200",
      projectId: "p1",
      fetchTicket: async () => `ticket-${++ticketSeq}`,
      onMessage: (msg) => received.push(msg.type),
      random: () => 0,
      WebSocketImpl: FakeSocket as unknown as SocketCtor,
    });
    conn.connect();
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const first = FakeSocket.instances[0]!;
    expect(first.url).toContain("ticket-1");
    first.serverOpen();
    expect(JSON.parse(first.sent[0]!)).toEqual({
      type: "subscribe",
      projectId: "p1",
      requestId: expect.any(String),
    });

    first.serverSend(JSON.stringify({ type: "event", event: { type: "issue.created" } }));
    expect(received).toEqual(["event"]);

    // Server drops the socket: a reconnect with a FRESH ticket is scheduled.
    first.serverClose();
    await vi.advanceTimersByTimeAsync(300);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    expect(FakeSocket.instances[1]!.url).toContain("ticket-2");

    conn.disconnect();
    FakeSocket.instances[1]!.serverClose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeSocket.instances).toHaveLength(2); // intentional close: no reconnect
  });
});
