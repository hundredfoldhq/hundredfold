import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { seesAll } from "./sees-all.js";
import { execFileSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-sfr-")));
process.env.HUNDREDFOLD_HOME = tmp;

const remoteRead = vi.fn();
const remoteProbe = vi.fn();
vi.mock("../../engines/remote-file-read.js", () => ({
  readRemoteSessionFile: (...args: unknown[]) => remoteRead(...args),
  probeRemoteSessionFiles: (...args: unknown[]) => remoteProbe(...args),
}));

const employees = new Map<string, Record<string, unknown>>();
vi.mock("../org-registry.js", () => ({ orgRegistry: () => employees }));

type Handler = typeof import("../session-file-read.js");
let handler: Handler;

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-sfr-outside-")));

beforeAll(async () => {
  const db = (await import("../../shared/db.js")).initDb();
  const insert = db.prepare(
    "INSERT INTO sessions (id, engine, source, source_ref, status, created_at, last_activity, employee) VALUES (?, 'claude', 'web', ?, 'idle', 't', 't', ?)",
  );
  insert.run("local-1", "web:local-1", "local-dev");
  insert.run("remote-1", "web:remote-1", "remote-dev");
  handler = await import("../session-file-read.js");

  fs.writeFileSync(path.join(outside, "report.md"), "# Report\n");
  fs.writeFileSync(path.join(outside, "shot.png"), PNG);
  fs.writeFileSync(path.join(outside, "diagram.svg"), "<svg onload=\"alert(1)\"/>");
  fs.writeFileSync(path.join(outside, "blob.txt"), Buffer.from([0x61, 0x00, 0x62]));
  fs.writeFileSync(path.join(tmp, "notes.txt"), "relative to home\n");
  fs.writeFileSync(path.join(outside, "run.sh"), "#!/bin/sh\nexport API_TOKEN=abc123secret\necho ok\n");
  fs.writeFileSync(path.join(outside, "Dockerfile"), "FROM node:24\n");
  fs.writeFileSync(path.join(outside, "main.py"), "print('hi')\n");
  fs.writeFileSync(path.join(outside, "fix.patch"), "--- a/x\n+++ b/x\n");
  fs.writeFileSync(path.join(outside, "build.log"), "Authorization: Bearer abc.def.ghi\n");
  fs.mkdirSync(path.join(tmp, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "secrets", "api-keys.json"), "{\"k\":\"v\"}");
  for (const name of ["knowledge", "files"]) fs.mkdirSync(path.join(tmp, name), { recursive: true });
  fs.writeFileSync(path.join(tmp, "knowledge", "playbook.md"), "# Playbook\n");
  fs.writeFileSync(path.join(tmp, "files", "handoff.txt"), "handoff\n");
});

beforeEach(() => {
  remoteRead.mockReset();
  remoteProbe.mockReset();
  employees.clear();
  employees.set("local-dev", { name: "local-dev" });
  employees.set("remote-dev", { name: "remote-dev", remoteHost: "build-box", remoteCwd: "/srv/work" });
});

function fakeRes() {
  const out: { status?: number; headers?: Record<string, unknown>; body?: Buffer | string } = {};
  const res = {
    writeHead(status: number, headers?: Record<string, unknown>) { out.status = status; out.headers = headers; return res; },
    end(body?: Buffer | string) { out.body = body; return res; },
  } as unknown as import("node:http").ServerResponse;
  return { res, out };
}

const context = { getConfig: () => ({}) } as unknown as import("../api.js").ApiContext;

async function call(
  sessionId: string,
  filePath: string | null,
  mode: "read" | "raw" = "read",
  caller: import("../session-comm-guards.js").CallerIdentity = { kind: "operator" },
) {
  const url = new URL(`http://gw/api/sessions/${sessionId}/files/${mode}`);
  if (filePath !== null) url.searchParams.set("path", filePath);
  const { res, out } = fakeRes();
  await handler.handleSessionFileRead(res, { sessionId, mode, url, caller, seen: seesAll }, context);
  const isJson = String(out.headers?.["Content-Type"] ?? "").startsWith("application/json");
  const json = isJson && out.body !== undefined ? JSON.parse(String(out.body)) : undefined;
  return { ...out, json };
}

describe("session file read — authority and shape", () => {
  it("refuses a capability-bound session caller", async () => {
    const r = await call("local-1", path.join(outside, "report.md"), "read", { kind: "session", callerId: "local-1" });
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/operator-only/);
  });

  it("refuses an unauthenticated caller", async () => {
    const r = await call("local-1", path.join(outside, "report.md"), "read", { kind: "unauthenticated" });
    expect(r.status).toBe(403);
  });

  it("requires a path and an existing session", async () => {
    expect((await call("local-1", null)).status).toBe(400);
    expect((await call("local-1", "a\u0001b.txt")).status).toBe(400);
    expect((await call("nope", path.join(outside, "report.md"))).status).toBe(404);
  });
});

describe("session file read — local agent", () => {
  it("previews an absolute text file on the gateway", async () => {
    const r = await call("local-1", path.join(outside, "report.md"));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ content: "# Report\n", binary: false, tooLarge: false, mime: "text/markdown" });
    expect(r.json.host).toBeUndefined();
  });

  it("resolves a relative path against the session's working directory (HUNDREDFOLD_HOME)", async () => {
    const r = await call("local-1", "notes.txt");
    expect(r.status).toBe(200);
    expect(r.json.resolvedPath).toBe(path.join(tmp, "notes.txt"));
  });

  it("applies the file-read policy", async () => {
    const r = await call("local-1", path.join(tmp, "secrets", "api-keys.json"));
    expect(r.status).toBe(403);
    expect(r.json.error).toMatch(/secrets/i);
  });

  it("answers 404 for a missing file", async () => {
    expect((await call("local-1", path.join(outside, "missing.md"))).status).toBe(404);
  });

  it.each(["main.py", "run.sh", "fix.patch", "Dockerfile", "build.log"])("previews %s (no known MIME) as text, judged by its content", async (name) => {
    const r = await call("local-1", path.join(outside, name));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ binary: false, mime: "text/plain" });
    expect(typeof r.json.content).toBe("string");
  });

  it("redacts secrets in text it returns, like the managed readers", async () => {
    const sh = await call("local-1", path.join(outside, "run.sh"));
    expect(sh.json.content).toContain("API_TOKEN=[REDACTED]");
    expect(sh.json.content).not.toContain("abc123secret");
    const log = await call("local-1", path.join(outside, "build.log"));
    expect(log.json.content).not.toContain("abc.def.ghi");
  });

  it("redacts a remote file's text too", async () => {
    remoteRead.mockImplementation(async ({ op }: { op: string }) => op === "vet"
      ? { ok: true, realPath: "/srv/work/.env.example", size: 30 }
      : { ok: true, realPath: "/srv/work/.env.example", size: 30, buffer: Buffer.from("GITHUB_TOKEN=ghp_abcdefghijklmnop\n") });
    const r = await call("remote-1", ".env.example");
    expect(r.json.content).not.toContain("ghp_abcdefghijklmnop");
  });

  it("marks a NUL-bearing text file binary without returning its bytes", async () => {
    const r = await call("local-1", path.join(outside, "blob.txt"));
    expect(r.json).toMatchObject({ binary: true, previewable: false });
    expect(r.json.content).toBeUndefined();
  });

  it("describes an image as previewable without inlining it", async () => {
    const r = await call("local-1", path.join(outside, "shot.png"));
    expect(r.json).toMatchObject({ binary: true, previewable: true, mime: "image/png", size: PNG.length });
    expect(r.json.content).toBeUndefined();
  });

  it("serves image bytes raw with headers that stop them executing", async () => {
    const r = await call("local-1", path.join(outside, "shot.png"), "raw");
    expect(r.status).toBe(200);
    expect(Buffer.compare(r.body as Buffer, PNG)).toBe(0);
    expect(r.headers).toMatchObject({
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
  });

  it("refuses a non-image raw request before reading its bytes", async () => {
    remoteRead.mockResolvedValue({ ok: true, realPath: "/srv/work/big.log", size: 15_000_000 });
    expect((await call("remote-1", "big.log", "raw")).status).toBe(415);
    expect(remoteRead).toHaveBeenCalledTimes(1);
    expect(remoteRead).toHaveBeenCalledWith(expect.objectContaining({ op: "vet" }));
  });

  it("refuses to serve SVG or text raw", async () => {
    expect((await call("local-1", path.join(outside, "diagram.svg"), "raw")).status).toBe(415);
    expect((await call("local-1", path.join(outside, "report.md"), "raw")).status).toBe(415);
    const svg = await call("local-1", path.join(outside, "diagram.svg"));
    expect(svg.json).toMatchObject({ binary: true, previewable: false });
  });
});

describe("session file read — remote agent", () => {
  it("reads on the build host, as the session's engine, and names the host", async () => {
    remoteRead.mockImplementation(async ({ op }: { op: string }) => op === "vet"
      ? { ok: true, realPath: "/srv/work/out/log.txt", size: 6 }
      : { ok: true, realPath: "/srv/work/out/log.txt", size: 6, buffer: Buffer.from("hello\n") });

    const r = await call("remote-1", "out/log.txt");

    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ host: "build-box", content: "hello\n", resolvedPath: "/srv/work/out/log.txt" });
    expect(remoteRead).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ remoteHost: "build-box", remoteCwd: "/srv/work" }),
      sessionId: "remote-1",
      engine: "claude",
      requestedPath: "out/log.txt",
      op: "vet",
    }));
  });

  it("passes the host's refusal through", async () => {
    remoteRead.mockResolvedValue({ ok: false, status: 502, error: "could not reach build-box" });
    const r = await call("remote-1", "/srv/work/x.md");
    expect(r.status).toBe(502);
    expect(r.json.error).toMatch(/build-box/);
  });

  it("never reads a remote agent's path on the gateway", async () => {
    remoteRead.mockResolvedValue({ ok: false, status: 404, error: "file not found" });
    const r = await call("remote-1", path.join(outside, "report.md"));
    expect(r.status).toBe(404);
    expect(remoteRead).toHaveBeenCalled();
  });
});

async function probe(
  sessionId: string | null,
  paths: string[],
  caller: import("../session-comm-guards.js").CallerIdentity = { kind: "operator" },
) {
  const url = new URL(sessionId ? `http://gw/api/sessions/${sessionId}/files/probe` : "http://gw/api/files/probe");
  for (const one of paths) url.searchParams.append("path", one);
  const { res, out } = fakeRes();
  await handler.handleSessionFileProbe(res, { sessionId, url, caller, seen: seesAll }, context);
  return { status: out.status, json: JSON.parse(String(out.body)) };
}

describe("session file probe — which paths would open", () => {
  it("is true only for a local file the reader would serve, judged without reading it", async () => {
    const found = path.join(outside, "report.md");
    const image = path.join(outside, "shot.png");
    const missing = path.join(outside, "missing.md");
    const secret = path.join(tmp, "secrets", "api-keys.json");
    const reads = vi.spyOn(fs, "readSync");
    const r = await probe("local-1", [found, image, "notes.txt", missing, secret, outside, "a\u0001/b.md"]);
    expect(r.status).toBe(200);
    expect(r.json.reachable).toEqual({
      [found]: true, [image]: true, "notes.txt": true,
      [missing]: false, [secret]: false, [outside]: false, "a\u0001/b.md": false,
    });
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });

  it.skipIf(process.platform === "win32")("says no to a FIFO without opening it, which would block", async () => {
    const fifo = path.join(outside, "pipe.log");
    execFileSync("mkfifo", [fifo]);
    expect((await probe("local-1", [fifo])).json.reachable).toEqual({ [fifo]: false });
  });

  it("asks the build host once for a remote session's paths, never the gateway's own disk", async () => {
    const local = path.join(outside, "report.md");
    remoteProbe.mockResolvedValue({ ok: true, readable: [true, false] });
    const r = await probe("remote-1", ["out/log.txt", local]);
    expect(r.json.reachable).toEqual({ "out/log.txt": true, [local]: false });
    expect(remoteProbe).toHaveBeenCalledTimes(1);
    expect(remoteProbe).toHaveBeenCalledWith(expect.objectContaining({
      target: expect.objectContaining({ remoteHost: "build-box", remoteCwd: "/srv/work" }),
      sessionId: "remote-1",
      engine: "claude",
      requestedPaths: ["out/log.txt", local],
    }));
  });

  it("passes on that the build host could not be asked", async () => {
    remoteProbe.mockResolvedValue({ ok: false, status: 502, error: "could not reach build-box" });
    const r = await probe("remote-1", ["out/log.txt"]);
    expect(r.status).toBe(502);
    expect(r.json.error).toMatch(/build-box/);
  });

  it("opens only the instance's own roots when no session is behind the link", async () => {
    const absolute = path.join(outside, "report.md");
    const r = await probe(null, ["knowledge/playbook.md", "files/handoff.txt", "knowledge/gone.md", "files/gone.txt", "secrets/api-keys.json", "knowledge/../secrets/api-keys.json", absolute]);
    expect(r.json.reachable).toEqual({
      "knowledge/playbook.md": true, "files/handoff.txt": true,
      "knowledge/gone.md": false, "files/gone.txt": false, "secrets/api-keys.json": false, "knowledge/../secrets/api-keys.json": false, [absolute]: false,
    });
  });

  it.skipIf(process.platform === "win32").each(["files", "uploads"])("says no to a FIFO under %s/ with no session, without hanging", async (root) => {
    fs.mkdirSync(path.join(tmp, root), { recursive: true });
    execFileSync("mkfifo", [path.join(tmp, root, "pipe.log")]);
    expect((await probe(null, [`${root}/pipe.log`])).json.reachable).toEqual({ [`${root}/pipe.log`]: false });
  });

  it("answers no, not 404, for a session that is gone", async () => {
    const r = await probe("nope", ["notes.txt", "knowledge/playbook.md"]);
    expect(r.status).toBe(200);
    expect(r.json.reachable).toEqual({ "notes.txt": false, "knowledge/playbook.md": false });
  });

  it("is the operator's alone, and bounded", async () => {
    const paths = ["knowledge/playbook.md"];
    expect((await probe("local-1", paths, { kind: "session", callerId: "local-1" })).status).toBe(403);
    expect((await probe(null, paths, { kind: "unauthenticated" })).status).toBe(403);
    expect((await probe("local-1", [])).status).toBe(400);
    expect((await probe("local-1", Array.from({ length: handler.MAX_PROBE_PATHS + 1 }, (_, i) => `a/${i}.md`))).status).toBe(400);
    expect((await probe("local-1", Array.from({ length: 5 }, (_, i) => `a/${i}${"x".repeat(4000)}.md`))).status).toBe(400);
  });
});

describe("handleSessionFileRoutes", () => {
  async function route(method: string, pathname: string) {
    const { res, out } = fakeRes();
    const url = new URL(`http://gw${pathname}`);
    const req = {} as import("node:http").IncomingMessage;
    const handled = await handler.handleSessionFileRoutes(req, res, { method, pathname: url.pathname, url }, { caller: () => ({ kind: "operator" }), seen: seesAll }, context);
    return { handled, ...out };
  }

  it("leaves other session routes alone", async () => {
    expect((await route("GET", "/api/sessions/local-1/files/write")).handled).toBe(false);
    expect((await route("POST", "/api/sessions/local-1/files/read")).handled).toBe(false);
    expect((await route("GET", "/api/sessions/local-1")).handled).toBe(false);
  });

  it("answers 404 for an attachment to an unknown session", async () => {
    expect(await route("POST", "/api/sessions/nope/attachments")).toMatchObject({ handled: true, status: 404 });
  });

  it("dispatches both probes", async () => {
    expect(await route("GET", "/api/sessions/local-1/files/probe?path=notes.txt")).toMatchObject({ handled: true, status: 200 });
    expect(await route("GET", "/api/files/probe?path=knowledge%2Fplaybook.md")).toMatchObject({ handled: true, status: 200 });
    expect((await route("GET", "/api/files/read?path=files%2Fhandoff.txt")).handled).toBe(false);
  });

  it("dispatches a file read", async () => {
    const r = await route("GET", `/api/sessions/local-1/files/read?path=${encodeURIComponent(path.join(outside, "report.md"))}`);
    expect(r).toMatchObject({ handled: true, status: 200 });
  });
});
