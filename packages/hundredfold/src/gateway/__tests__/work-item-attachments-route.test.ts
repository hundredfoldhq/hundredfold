import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  api,
  attachments,
  call,
  comments,
  ctx,
  emittedEvents,
  makeRes,
  operatorHeaders,
  reg,
  store,
  tmp,
  toolHeaders,
  upload,
} from "./helpers/work-item-attachments-harness.js";
import type { ApiRequest } from "./helpers/work-item-attachments-harness.js";

/**
 * Route-level tests for Todos v2 slice 5: attachment upload (multipart + JSON
 * path), list, removal authority, the departments surface, and the label-PUT
 * array cap. Reading an attachment back lives in
 * work-item-attachments-download.test.ts. Drives handleApiRequest directly
 * against a throwaway HUNDREDFOLD_HOME.
 */

describe("POST /api/work-items/:id/attachments (multipart)", () => {
  it("uploads a file with sniffed mime and server-stamped uploader, and appears in the list", async () => {
    const item = store.createWorkItem({ title: "upload host" });
    const content = Buffer.from("route upload bytes");
    const posted = await upload(`/api/work-items/${item.id}/attachments`, { file: { name: "shot.png", content } }, operatorHeaders);
    expect(posted.status).toBe(201);
    const attachment = posted.body.attachment;
    expect(attachment.id).toMatch(/^wia_[0-9a-f]{12}$/);
    expect(attachment.filename).toBe("shot.png");
    expect(attachment.mime).toBe("image/png"); // sniffed from the extension
    expect(attachment.bytes).toBe(content.length);
    expect(attachment.uploadedBy).toBe("operator");
    expect(attachment.commentId).toBeNull();
    expect(path.isAbsolute(attachment.storagePath)).toBe(true);

    const listed = await call("GET", `/api/work-items/${item.id}/attachments`, undefined, operatorHeaders);
    expect(listed.status).toBe(200);
    expect(listed.body.attachments.map((a: { id: string }) => a.id)).toEqual([attachment.id]);
  });

  it("attaches to a comment via the commentId field; a foreign comment is 403", async () => {
    const item = store.createWorkItem({ title: "comment target" });
    const worker = reg.createSession({ engine: "codex", source: "web", sourceRef: "att-worker", employee: "platform-worker" });
    const stranger = reg.createSession({ engine: "codex", source: "web", sourceRef: "att-stranger", employee: "solo-worker" });
    const comment = comments.addComment({ workItemId: item.id, body: "worker's comment", author: "platform-worker", authorKind: "employee" });

    const denied = await upload(
      `/api/work-items/${item.id}/attachments`,
      { file: { name: "steal.txt", content: Buffer.from("x") }, fields: { commentId: comment.id } },
      toolHeaders(stranger.id),
    );
    expect(denied.status).toBe(403);

    const posted = await upload(
      `/api/work-items/${item.id}/attachments`,
      { file: { name: "mine.txt", content: Buffer.from("worker bytes") }, fields: { commentId: comment.id } },
      toolHeaders(worker.id),
    );
    expect(posted.status).toBe(201);
    expect(posted.body.attachment.commentId).toBe(comment.id);
    expect(posted.body.attachment.uploadedBy).toBe("platform-worker");
  });

  it("maps comment failures: unknown/cross-item comment 404, tombstoned comment 409", async () => {
    const a = store.createWorkItem({ title: "map a" });
    const b = store.createWorkItem({ title: "map b" });
    const onB = comments.addComment({ workItemId: b.id, body: "on b", author: "operator", authorKind: "operator" });
    const gone = comments.addComment({ workItemId: a.id, body: "going", author: "operator", authorKind: "operator" });
    comments.tombstoneComment(gone.id, { author: "operator", authorKind: "operator", operator: true });

    const cross = await upload(
      `/api/work-items/${a.id}/attachments`,
      { file: { name: "x.txt", content: Buffer.from("x") }, fields: { commentId: onB.id } },
      operatorHeaders,
    );
    expect(cross.status).toBe(404);

    const unknown = await upload(
      `/api/work-items/${a.id}/attachments`,
      { file: { name: "x.txt", content: Buffer.from("x") }, fields: { commentId: "wic_000000000000" } },
      operatorHeaders,
    );
    expect(unknown.status).toBe(404);

    const deleted = await upload(
      `/api/work-items/${a.id}/attachments`,
      { file: { name: "x.txt", content: Buffer.from("x") }, fields: { commentId: gone.id } },
      operatorHeaders,
    );
    expect(deleted.status).toBe(409);
  });

  it("rejects an oversize multipart upload with 413 and stores nothing", async () => {
    const item = store.createWorkItem({ title: "oversize" });
    const over = Buffer.alloc(attachments.ATTACHMENT_MAX_BYTES + 1, 3);
    const posted = await upload(`/api/work-items/${item.id}/attachments`, { file: { name: "big.bin", content: over } }, operatorHeaders);
    expect(posted.status).toBe(413);
    expect(attachments.listAttachments(item.id)).toHaveLength(0);
  });

  it("rejects anonymous and file-less uploads", async () => {
    const item = store.createWorkItem({ title: "anon" });
    const anon = await upload(`/api/work-items/${item.id}/attachments`, { file: { name: "x.txt", content: Buffer.from("x") } });
    expect(anon.status).toBe(403);
    const empty = await upload(`/api/work-items/${item.id}/attachments`, { fields: { commentId: "" } }, operatorHeaders);
    expect(empty.status).toBe(400);
  });
});

describe("POST /api/work-items/:id/attachments — multipart hardening (review F3)", () => {
  const boundary = "----hundredfoldHardeningBoundary";

  function rawPart(name: string, filename: string | null, content: Buffer | string): Buffer {
    const disposition = filename === null
      ? `Content-Disposition: form-data; name="${name}"\r\n\r\n`
      : `Content-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
    return Buffer.concat([Buffer.from(`--${boundary}\r\n${disposition}`), Buffer.isBuffer(content) ? content : Buffer.from(content), Buffer.from("\r\n")]);
  }

  async function rawUpload(urlPath: string, parts: Buffer[], headers: Record<string, string> = {}, contentLength?: number) {
    const body = Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
    const req = Object.assign(Readable.from([body]), {
      method: "POST",
      url: urlPath,
      headers: {
        host: "localhost",
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "content-length": String(contentLength ?? body.length),
        ...headers,
      },
    }) as unknown as ApiRequest;
    const cap = makeRes();
    await api.handleApiRequest(req, cap.res, ctx);
    return cap;
  }

  it("refuses a second file part early — exactly one file field, nothing stored (multi-file regression)", async () => {
    const item = store.createWorkItem({ title: "multi-file" });
    const got = await rawUpload(`/api/work-items/${item.id}/attachments`, [
      rawPart("file", "one.bin", Buffer.alloc(1024 * 1024, 1)),
      rawPart("file", "two.bin", "second part"),
    ], operatorHeaders);
    expect(got.status).toBe(400);
    expect(String(got.body.error)).toMatch(/one file/i);
    expect(attachments.listAttachments(item.id)).toHaveLength(0);
  });

  it('refuses a file part not named "file"', async () => {
    const item = store.createWorkItem({ title: "wrong field" });
    const got = await rawUpload(`/api/work-items/${item.id}/attachments`, [
      rawPart("payload", "sneaky.bin", "x"),
    ], operatorHeaders);
    expect(got.status).toBe(400);
    expect(String(got.body.error)).toMatch(/"file"/);
    expect(attachments.listAttachments(item.id)).toHaveLength(0);
  });

  it("refuses excess non-file fields and oversized field values", async () => {
    const item = store.createWorkItem({ title: "field limits" });
    const many = Array.from({ length: 8 }, (_, i) => rawPart(`field-${i}`, null, "v"));
    const excess = await rawUpload(`/api/work-items/${item.id}/attachments`, [...many, rawPart("file", "a.txt", "a")], operatorHeaders);
    expect(excess.status).toBe(400);

    const fat = await rawUpload(`/api/work-items/${item.id}/attachments`, [
      rawPart("commentId", null, "x".repeat(64 * 1024)),
      rawPart("file", "a.txt", "a"),
    ], operatorHeaders);
    expect(fat.status).toBe(400);
    expect(attachments.listAttachments(item.id)).toHaveLength(0);
  });

  it("enforces an aggregate request-byte ceiling up front", async () => {
    const item = store.createWorkItem({ title: "aggregate ceiling" });
    const got = await rawUpload(
      `/api/work-items/${item.id}/attachments`,
      [rawPart("file", "small.txt", "tiny")],
      operatorHeaders,
      attachments.ATTACHMENT_MAX_BYTES + 10 * 1024 * 1024, // declared way beyond the ceiling
    );
    expect(got.status).toBe(413);
    expect(attachments.listAttachments(item.id)).toHaveLength(0);
  });
});

describe("POST /api/work-items/:id/attachments (JSON path)", () => {
  it("ingests a local file by path — filename defaults to the basename, mime sniffed", async () => {
    const item = store.createWorkItem({ title: "json path" });
    const source = path.join(tmp, "screenshot.jpeg");
    fs.writeFileSync(source, "jpeg-ish bytes");
    const posted = await call("POST", `/api/work-items/${item.id}/attachments`, { path: source }, operatorHeaders);
    expect(posted.status).toBe(201);
    expect(posted.body.attachment.filename).toBe("screenshot.jpeg");
    expect(posted.body.attachment.mime).toBe("image/jpeg");
    expect(posted.body.attachment.sha256).toBe(createHash("sha256").update("jpeg-ish bytes").digest("hex"));
    // The SOURCE file is copied, never consumed.
    expect(fs.existsSync(source)).toBe(true);
  });

  it("gates the source through assessFileRead: a benign file passes for a capability-bound session, secrets and symlinks-to-secrets are refused (review F1)", async () => {
    const item = store.createWorkItem({ title: "policy gate" });
    const worker = reg.createSession({ engine: "codex", source: "web", sourceRef: "f1-worker", employee: "platform-worker" });

    // A benign local file is the locked MCP contract — allowed for a session.
    const benign = path.join(tmp, "benign-note.txt");
    fs.writeFileSync(benign, "benign bytes");
    const ok = await call("POST", `/api/work-items/${item.id}/attachments`, { path: benign }, toolHeaders(worker.id));
    expect(ok.status).toBe(201);
    expect(ok.body.attachment.uploadedBy).toBe("platform-worker");

    // A direct Hundredfold-secrets path is refused by the existing read policy.
    const secretsDir = path.join(tmp, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    const secret = path.join(secretsDir, "api-keys.json");
    fs.writeFileSync(secret, "{}");
    const direct = await call("POST", `/api/work-items/${item.id}/attachments`, { path: secret }, toolHeaders(worker.id));
    expect(direct.status).toBe(403);
    expect(String(direct.body.error)).toMatch(/secret/i);

    // A symlink pointing into secrets is canonicalized and refused too.
    const link = path.join(tmp, "innocent-looking.json");
    fs.symlinkSync(secret, link);
    const viaLink = await call("POST", `/api/work-items/${item.id}/attachments`, { path: link }, toolHeaders(worker.id));
    expect(viaLink.status).toBe(403);

    // Nothing from the refused sources reached the store.
    expect(attachments.listAttachments(item.id).map((a) => a.filename)).toEqual(["benign-note.txt"]);
  });

  it("404s an unknown source path and 400s a missing one", async () => {
    const item = store.createWorkItem({ title: "json path bad" });
    const missing = await call("POST", `/api/work-items/${item.id}/attachments`, { path: path.join(tmp, "nope.txt") }, operatorHeaders);
    expect(missing.status).toBe(404);
    const empty = await call("POST", `/api/work-items/${item.id}/attachments`, {}, operatorHeaders);
    expect(empty.status).toBe(400);
  });
});

describe("DELETE /api/work-items/:id/attachments/:aid", () => {
  it("uploader-or-operator: a stranger is 403, the uploader removes, double-delete 404s", async () => {
    const item = store.createWorkItem({ title: "delete authority" });
    const worker = reg.createSession({ engine: "codex", source: "web", sourceRef: "del-worker", employee: "platform-worker" });
    const stranger = reg.createSession({ engine: "codex", source: "web", sourceRef: "del-stranger", employee: "solo-worker" });
    const posted = await upload(
      `/api/work-items/${item.id}/attachments`,
      { file: { name: "workers.txt", content: Buffer.from("worker upload") } },
      toolHeaders(worker.id),
    );
    expect(posted.status).toBe(201);
    const id = posted.body.attachment.id;

    expect((await call("DELETE", `/api/work-items/${item.id}/attachments/${id}`, undefined, toolHeaders(stranger.id))).status).toBe(403);
    const removed = await call("DELETE", `/api/work-items/${item.id}/attachments/${id}`, undefined, toolHeaders(worker.id));
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect((await call("DELETE", `/api/work-items/${item.id}/attachments/${id}`, undefined, operatorHeaders)).status).toBe(404);
  });
});

describe("GET /api/departments", () => {
  it("lists registered departments with prefixes and live Todo counts", async () => {
    store.createWorkItem({ title: "dept 1", department: "aviation" });
    store.createWorkItem({ title: "dept 2", department: "aviation" });
    store.createWorkItem({ title: "dept 3", department: "biology" });
    const got = await call("GET", "/api/departments", undefined, operatorHeaders);
    expect(got.status).toBe(200);
    const bySlug = new Map(
      (got.body.departments as Array<{ slug: string; prefix: string; createdAt: string; todoCount: number }>).map((d) => [d.slug, d]),
    );
    expect(bySlug.get("aviation")).toMatchObject({ prefix: "AVI", todoCount: 2 });
    expect(bySlug.get("biology")?.todoCount).toBe(1);
    expect(typeof bySlug.get("aviation")?.createdAt).toBe("string");
  });
});

describe("PUT /api/work-items/:id/labels — array cap (HTTP parity with MCP)", () => {
  it("refuses more than 100 entries with a 400", async () => {
    const item = store.createWorkItem({ title: "label cap" });
    const labels = Array.from({ length: 101 }, (_, i) => `label-${i}`);
    const got = await call("PUT", `/api/work-items/${item.id}/labels`, { labels }, operatorHeaders);
    expect(got.status).toBe(400);
    expect(got.body.error).toMatch(/100/);
  });
});

describe("attachment writes emit company:changed for the parent Todo", () => {
  it("upload and delete each emit one entity=todo event; a refused upload emits nothing", async () => {
    const item = store.createWorkItem({ title: "live attachment item" });

    emittedEvents.length = 0;
    const posted = await upload(
      `/api/work-items/${item.id}/attachments`,
      { file: { name: "live.txt", content: Buffer.from("live bytes") } },
      operatorHeaders,
    );
    expect(posted.status).toBe(201);
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "company:changed",
      payload: expect.objectContaining({ entity: "todo", action: "attachment-added", id: item.id }),
    }));

    emittedEvents.length = 0;
    const removed = await call(
      "DELETE",
      `/api/work-items/${item.id}/attachments/${posted.body.attachment.id}`,
      undefined,
      operatorHeaders,
    );
    expect(removed.status).toBe(200);
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "company:changed",
      payload: expect.objectContaining({ entity: "todo", action: "attachment-removed", id: item.id }),
    }));

    emittedEvents.length = 0;
    const refused = await upload(`/api/work-items/${item.id}/attachments`, {}, operatorHeaders);
    expect(refused.status).toBe(400);
    expect(emittedEvents).toEqual([]);
  });
});

describe("same-filename re-attach over the routes", () => {
  it("lists one current row per filename by default and every version with includeSuperseded=1", async () => {
    const item = store.createWorkItem({ title: "reattach host" });
    const url = `/api/work-items/${item.id}/attachments`;
    const first = await upload(url, { file: { name: "notes.md", content: Buffer.from("first") } }, operatorHeaders);
    const second = await upload(url, { file: { name: "notes.md", content: Buffer.from("second, longer") } }, operatorHeaders);
    const other = await upload(url, { file: { name: "other.md", content: Buffer.from("other") } }, operatorHeaders);
    expect([first.status, second.status, other.status]).toEqual([201, 201, 201]);
    expect(first.body.attachment.supersedes).toBeUndefined();
    expect(second.body.attachment.supersedes).toBe(first.body.attachment.id);
    expect(other.body.attachment.supersedes).toBeUndefined();

    const listed = await call("GET", url, undefined, operatorHeaders);
    expect(listed.body.attachments.map((a: { id: string }) => a.id)).toEqual([second.body.attachment.id, other.body.attachment.id]);
    expect(listed.body.attachments[0].earlierVersions).toEqual([first.body.attachment.id]);

    const everything = await call("GET", `${url}?includeSuperseded=1`, undefined, operatorHeaders);
    expect(everything.body.attachments.map((a: { id: string; supersededBy: string | null }) => [a.id, a.supersededBy])).toEqual([
      [first.body.attachment.id, second.body.attachment.id],
      [second.body.attachment.id, null],
      [other.body.attachment.id, null],
    ]);

    // The superseded version is still downloadable by id.
    const download = await call("GET", `${url}/${first.body.attachment.id}?download=1`, undefined, operatorHeaders);
    expect(download.status).toBe(200);
  });

  it("a comment-scoped upload of an already-attached name stays alongside it", async () => {
    const item = store.createWorkItem({ title: "reattach comment" });
    const url = `/api/work-items/${item.id}/attachments`;
    const comment = comments.addComment({ workItemId: item.id, body: "c", author: "operator", authorKind: "operator" });
    const onItem = await upload(url, { file: { name: "shot.png", content: Buffer.from("item") } }, operatorHeaders);
    const onComment = await upload(url, { file: { name: "shot.png", content: Buffer.from("comment") }, fields: { commentId: comment.id } }, operatorHeaders);
    const listed = await call("GET", url, undefined, operatorHeaders);
    expect(listed.body.attachments.map((a: { id: string }) => a.id)).toEqual([onItem.body.attachment.id, onComment.body.attachment.id]);
  });
});

describe("replacing an attachment over the routes (replaces)", () => {
  const owner = () => reg.createSession({ engine: "codex", source: "web", sourceRef: `rep-owner-${Math.random()}`, employee: "platform-worker" });
  const stranger = () => reg.createSession({ engine: "codex", source: "web", sourceRef: `rep-stranger-${Math.random()}`, employee: "solo-worker" });
  const versions = async (itemId: string) =>
    (await call("GET", `/api/work-items/${itemId}/attachments?includeSuperseded=1`, undefined, operatorHeaders)).body.attachments as Array<{
      id: string;
      filename: string;
      supersededBy: string | null;
      earlierVersions?: string[];
    }>;

  it("multipart: keeps the target's name when none is sent, new bytes current, old version listed under it and still downloadable", async () => {
    const item = store.createWorkItem({ title: "replace route" });
    const url = `/api/work-items/${item.id}/attachments`;
    const first = await upload(url, { file: { name: "report.md", content: Buffer.from("v1") } }, operatorHeaders);
    // The uploaded part's own filename is irrelevant to a replace: it keeps the target's name.
    const replaced = await upload(url, { file: { name: "scratch-copy.md", content: Buffer.from("v2, longer") }, fields: { replaces: first.body.attachment.id } }, operatorHeaders);
    expect(replaced.status).toBe(201);
    expect(replaced.body.attachment.filename).toBe("report.md");
    expect(replaced.body.attachment.supersedes).toBe(first.body.attachment.id);

    const listed = await call("GET", url, undefined, operatorHeaders);
    expect(listed.body.attachments.map((a: { id: string }) => a.id)).toEqual([replaced.body.attachment.id]);
    expect(listed.body.attachments[0].earlierVersions).toEqual([first.body.attachment.id]);
    const old = await call("GET", `${url}/${first.body.attachment.id}?download=1`, undefined, operatorHeaders);
    expect(old.status).toBe(200);
  });

  it("JSON path: replaces from a gateway-side file, optionally under a new filename that carries the chain", async () => {
    const item = store.createWorkItem({ title: "replace json" });
    const url = `/api/work-items/${item.id}/attachments`;
    const first = await upload(url, { file: { name: "a.txt", content: Buffer.from("one") } }, operatorHeaders);
    const source = path.join(tmp, "replace-source.txt");
    fs.writeFileSync(source, "two");
    const replaced = await call("POST", url, { path: source, replaces: first.body.attachment.id, filename: "b.txt" }, operatorHeaders);
    expect(replaced.status).toBe(201);
    expect(replaced.body.attachment.filename).toBe("b.txt");
    expect((await versions(item.id)).map((a) => [a.id, a.filename, a.supersededBy])).toEqual([
      [first.body.attachment.id, "b.txt", replaced.body.attachment.id],
      [replaced.body.attachment.id, "b.txt", null],
    ]);
  });

  it("uploader-or-operator, the same refusal as DELETE: a stranger is 403 on both and nothing changes", async () => {
    const item = store.createWorkItem({ title: "replace authority route" });
    const url = `/api/work-items/${item.id}/attachments`;
    const mine = owner();
    const other = stranger();
    const posted = await upload(url, { file: { name: "mine.txt", content: Buffer.from("owner bytes") } }, toolHeaders(mine.id));
    const id = posted.body.attachment.id;

    const replaceRefused = await upload(url, { file: { name: "mine.txt", content: Buffer.from("hijack") }, fields: { replaces: id } }, toolHeaders(other.id));
    const deleteRefused = await call("DELETE", `${url}/${id}`, undefined, toolHeaders(other.id));
    expect([replaceRefused.status, deleteRefused.status]).toEqual([403, 403]);
    expect(replaceRefused.body.error).toMatch(/only the uploader \(or the operator\) may replace/);
    expect(deleteRefused.body.error).toMatch(/only the uploader \(or the operator\) may remove/);
    expect((await versions(item.id)).map((a) => a.id)).toEqual([id]);

    expect((await upload(url, { file: { name: "mine.txt", content: Buffer.from("owner v2") }, fields: { replaces: id } }, toolHeaders(mine.id))).status).toBe(201);
  });

  it("maps the failures and leaves the existing attachment alone: unchanged 409, unknown target 404, bad id 400, taken name 409, over the cap 413", async () => {
    const item = store.createWorkItem({ title: "replace failures route" });
    const url = `/api/work-items/${item.id}/attachments`;
    const a = await upload(url, { file: { name: "a.txt", content: Buffer.from("alpha") } }, operatorHeaders);
    await upload(url, { file: { name: "b.txt", content: Buffer.from("beta") } }, operatorHeaders);
    const id = a.body.attachment.id;
    const rows = async () => (await versions(item.id)).map((x) => x.id);
    const before = await rows();

    const unchanged = await upload(url, { file: { name: "a.txt", content: Buffer.from("alpha") }, fields: { replaces: id } }, operatorHeaders);
    expect([unchanged.status, unchanged.body.code]).toEqual([409, "attachment_unchanged"]);
    const unknown = await upload(url, { file: { name: "a.txt", content: Buffer.from("x") }, fields: { replaces: "wia_000000000000" } }, operatorHeaders);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatch(/not found on Todo/);
    const malformed = await upload(url, { file: { name: "a.txt", content: Buffer.from("x") }, fields: { replaces: "nope" } }, operatorHeaders);
    expect(malformed.status).toBe(400);
    const taken = await upload(url, { file: { name: "a.txt", content: Buffer.from("x") }, fields: { replaces: id, filename: "b.txt" } }, operatorHeaders);
    expect([taken.status, taken.body.code]).toEqual([409, "attachment_name_taken"]);
    const big = await upload(url, { file: { name: "a.txt", content: Buffer.alloc(25 * 1024 * 1024 + 1) }, fields: { replaces: id } }, operatorHeaders);
    expect(big.status).toBe(413);

    expect(await rows()).toEqual(before);
    expect(fs.readFileSync(attachments.getAttachment(id)!.storagePath, "utf8")).toBe("alpha");
  });

  it("a replace emits one attachment-added event for the Todo; a refused one emits none", async () => {
    const item = store.createWorkItem({ title: "replace emits" });
    const url = `/api/work-items/${item.id}/attachments`;
    const first = await upload(url, { file: { name: "e.txt", content: Buffer.from("e1") } }, operatorHeaders);
    emittedEvents.length = 0;
    await upload(url, { file: { name: "e.txt", content: Buffer.from("e1") }, fields: { replaces: first.body.attachment.id } }, operatorHeaders);
    expect(emittedEvents).toEqual([]);
    await upload(url, { file: { name: "e.txt", content: Buffer.from("e2") }, fields: { replaces: first.body.attachment.id } }, operatorHeaders);
    expect(emittedEvents).toContainEqual(expect.objectContaining({ payload: expect.objectContaining({ entity: "todo", action: "attachment-added", id: item.id }) }));
  });
});
