import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bearer,
  makeProject,
  makeTestApp,
  registerUser,
  resetDb,
  type RegisteredUser,
  type TestApp,
} from "../helpers.js";
import { InMemoryObjectStorage } from "../../src/storage/objectStorage.js";

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Real PNG magic bytes + payload (content sniffing requires honest types). */
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("fake-png-bytes"),
]);

function uploadBody(filename: string, contentType: string, content: string | Buffer) {
  const boundary = "----devpulse-test-boundary-1234";
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, data, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("issue attachments (MinIO/S3 object storage)", () => {
  let ctx: TestApp;
  let storage: InMemoryObjectStorage;
  let owner: RegisteredUser;
  let member: RegisteredUser;
  let commenter: RegisteredUser;
  let viewer: RegisteredUser;
  let projectId: string;
  let issueId: string;

  async function addWithRole(user: RegisteredUser, role: string): Promise<void> {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: user.email, role },
    });
    expect(res.statusCode).toBe(201);
  }

  const upload = (user: RegisteredUser, filename: string, contentType: string, content: string | Buffer) =>
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues/${issueId}/attachments`,
      headers: { ...bearer(user.accessToken), ...uploadBody(filename, contentType, content).headers },
      payload: uploadBody(filename, contentType, content).payload,
    });

  beforeEach(async () => {
    storage = new InMemoryObjectStorage();
    ctx = await makeTestApp({ storage });
    await resetDb(ctx.prisma);
    owner = await registerUser(ctx.app, "owner@example.com", "Owner");
    projectId = (await makeProject(ctx.app, owner)).id;
    member = await registerUser(ctx.app, "member@example.com", "Member");
    commenter = await registerUser(ctx.app, "commenter@example.com", "Commenter");
    viewer = await registerUser(ctx.app, "viewer@example.com", "Viewer");
    await addWithRole(member, "member");
    await addWithRole(commenter, "commenter");
    await addWithRole(viewer, "viewer");
    const created = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/issues`,
      headers: bearer(member.accessToken),
      payload: { title: "Bug with screenshot", description: "" },
    });
    issueId = (created.json() as { id: string }).id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it("upload → list → download round-trips bytes; metadata hides object keys", async () => {
    const content = PNG_BYTES;
    const up = await upload(member, "screen shot.png", "image/png", content);
    expect(up.statusCode).toBe(201);
    const att = up.json() as Record<string, unknown>;
    expect(att).toMatchObject({
      filename: "screen shot.png",
      contentType: "image/png",
      sizeBytes: content.length,
      sha256: sha256(content),
      uploadedById: member.id,
    });
    expect(att.objectKey).toBeUndefined();
    expect(att.bucket).toBeUndefined();
    const id = att.id as string;
    expect(storage.has(`projects/${projectId}/issues/${issueId}/${id}`)).toBe(true);

    const list = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/${issueId}/attachments`,
      headers: bearer(viewer.accessToken),
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    // Viewers may download (issues.read) even though they cannot upload.
    const down = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/attachments/${id}/download`,
      headers: bearer(viewer.accessToken),
    });
    expect(down.statusCode).toBe(200);
    expect(down.headers["content-disposition"]).toContain("attachment");
    expect(down.headers["x-content-type-options"]).toBe("nosniff");
    expect(down.rawPayload.equals(content)).toBe(true);
  });

  it("viewer cannot upload (403); commenter can (screenshots belong in comments)", async () => {
    expect((await upload(viewer, "v.png", "image/png", PNG_BYTES)).statusCode).toBe(403);
    expect((await upload(commenter, "c.png", "image/png", PNG_BYTES)).statusCode).toBe(201);
  });

  it("rejects content whose bytes do not match the declared type (spoofing)", async () => {
    const res = await upload(member, "liar.png", "image/png", "just plain text, not a png");
    expect(res.statusCode).toBe(400);
  });

  it("rejects disallowed content types with 400", async () => {
    const res = await upload(member, "evil.exe", "application/x-msdownload", "MZ");
    expect(res.statusCode).toBe(400);
  });

  it("rejects oversize uploads beyond MAX_ATTACHMENT_BYTES with 400", async () => {
    const small = await makeTestApp({
      storage: new InMemoryObjectStorage(),
      envOverrides: { MAX_ATTACHMENT_BYTES: "8" },
    });
    try {
      await resetDb(small.prisma);
      const o = await registerUser(small.app, "tiny@example.com", "Tiny");
      const p = (await makeProject(small.app, o)).id;
      const issue = await small.app.inject({
        method: "POST",
        url: `/api/v1/projects/${p}/issues`,
        headers: bearer(o.accessToken),
        payload: { title: "T", description: "" },
      });
      const iid = (issue.json() as { id: string }).id;
      const res = await small.app.inject({
        method: "POST",
        url: `/api/v1/projects/${p}/issues/${iid}/attachments`,
        headers: { ...bearer(o.accessToken), ...uploadBody("big.txt", "text/plain", "123456789").headers },
        payload: uploadBody("big.txt", "text/plain", "123456789").payload,
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await small.close();
    }
  });

  it("delete: only uploader/maintainer/owner; object + metadata gone; activity written", async () => {
    const up = await upload(member, "log.txt", "text/plain", "hello");
    const id = (up.json() as { id: string }).id;

    const denied = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/attachments/${id}`,
      headers: bearer(commenter.accessToken),
    });
    expect(denied.statusCode).toBe(403);

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `/api/v1/attachments/${id}`,
      headers: bearer(member.accessToken),
    });
    expect(del.statusCode).toBe(204);
    expect(storage.has(`projects/${projectId}/issues/${issueId}/${id}`)).toBe(false);

    const down = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/attachments/${id}/download`,
      headers: bearer(member.accessToken),
    });
    expect(down.statusCode).toBe(404);

    const act = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/activity?limit=100`,
      headers: bearer(owner.accessToken),
    });
    const types = (act.json() as { items: Array<{ type: string }> }).items.map((i) => i.type);
    expect(types).toContain("attachment.added");
    expect(types).toContain("attachment.removed");
  });

  it("cross-project attachment ids are 404 for members of another project", async () => {
    const up = await upload(member, "a.txt", "text/plain", "hi");
    const id = (up.json() as { id: string }).id;
    const outsider = await registerUser(ctx.app, "elsewhere@example.com", "Else");
    const otherProject = (await makeProject(ctx.app, owner, { name: "Other" })).id;
    await ctx.app.inject({
      method: "POST",
      url: `/api/v1/projects/${otherProject}/members`,
      headers: bearer(owner.accessToken),
      payload: { email: outsider.email, role: "member" },
    });
    const res = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/attachments/${id}/download`,
      headers: bearer(outsider.accessToken),
    });
    expect(res.statusCode).toBe(404);
  });

  it("unknown issue attachment list is 404; unconfigured storage fails closed (500)", async () => {
    const missing = await ctx.app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/issues/00000000-0000-0000-0000-000000000000/attachments`,
      headers: bearer(owner.accessToken),
    });
    expect(missing.statusCode).toBe(404);

    const bare = await makeTestApp();
    try {
      await resetDb(bare.prisma);
      const o = await registerUser(bare.app, "bare@example.com", "Bare");
      const p = (await makeProject(bare.app, o)).id;
      const issue = await bare.app.inject({
        method: "POST",
        url: `/api/v1/projects/${p}/issues`,
        headers: bearer(o.accessToken),
        payload: { title: "T", description: "" },
      });
      const iid = (issue.json() as { id: string }).id;
      const res = await bare.app.inject({
        method: "POST",
        url: `/api/v1/projects/${p}/issues/${iid}/attachments`,
        headers: { ...bearer(o.accessToken), ...uploadBody("x.txt", "text/plain", "x").headers },
        payload: uploadBody("x.txt", "text/plain", "x").payload,
      });
      expect(res.statusCode).toBe(500);
    } finally {
      await bare.close();
    }
  });
});
