import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3ObjectStorage } from "../src/storage/objectStorage.js";

/** Minimal path-style S3 stub: enough of Put/Get/Delete to prove the real
 *  AWS SDK client talks to a MinIO-shaped endpoint correctly. */
describe("S3ObjectStorage against a stub S3 endpoint", () => {
  let server: Server;
  let storage: S3ObjectStorage;
  const objects = new Map<string, Buffer>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://stub");
        const key = decodeURIComponent(url.pathname.replace(/^\/devpulse-attachments\//, ""));
        if (req.method === "PUT") {
          objects.set(key, Buffer.concat(chunks));
          res.writeHead(200).end();
        } else if (req.method === "GET" || req.method === "HEAD") {
          const body = objects.get(key);
          if (!body) {
            res.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
          } else if (req.method === "HEAD") {
            res.writeHead(200, { "content-length": String(body.length) }).end();
          } else {
            res.writeHead(200, { "content-length": String(body.length) }).end(body);
          }
        } else if (req.method === "DELETE") {
          objects.delete(key);
          res.writeHead(204).end();
        } else {
          res.writeHead(405).end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    storage = new S3ObjectStorage({
      endpoint: `http://127.0.0.1:${port}`,
      region: "us-east-1",
      bucket: "devpulse-attachments",
      accessKeyId: "test-access",
      secretAccessKey: "test-secret",
      forcePathStyle: true,
    });
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("put → get returns identical bytes; delete removes the object", async () => {
    await storage.put("projects/p1/issues/i1/a1", Buffer.from("payload-bytes"), "text/plain");
    const got = await storage.get("projects/p1/issues/i1/a1");
    expect(got.toString()).toBe("payload-bytes");
    await storage.delete("projects/p1/issues/i1/a1");
    await expect(storage.get("projects/p1/issues/i1/a1")).rejects.toThrow();
  });
});
