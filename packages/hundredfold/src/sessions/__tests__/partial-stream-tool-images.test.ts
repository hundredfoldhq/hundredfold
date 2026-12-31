import fs from "node:fs";
import { seesAll } from "../../gateway/__tests__/sees-all.js";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StreamDelta } from "../../shared/types.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-tool-images-"));
process.env.HUNDREDFOLD_HOME = home;
const dbModule = await import("../../shared/db.js");

type Registry = typeof import("../registry.js");
let registry: Registry;
let partial: typeof import("../partial-stream.js");
let files: typeof import("../../gateway/files.js");
let server: http.Server;
let base: string;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("a-small-picture")]);
const image = { mimeType: "image/png" as const, data: PNG.toString("base64") };

function session(ref: string): string {
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${ref}`, prompt: "q" });
  registry.insertMessage(created.id, "user", "q");
  registry.updateSession(created.id, { status: "running", attemptToken: ref });
  return created.id;
}

const call = (toolId: string, name = "Read"): StreamDelta => ({ type: "tool_use", content: name, toolName: name, toolId });
const result = (toolId: string, extra: Partial<StreamDelta> = {}, name = "Read"): StreamDelta => ({ type: "tool_result", content: name, toolName: name, toolId, ...extra });

beforeAll(async () => {
  dbModule.initDb();
  registry = await import("../registry.js");
  partial = await import("../partial-stream.js");
  files = await import("../../gateway/files.js");
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    void files.handleFilesRequest(req, res, { method: req.method ?? "GET", pathname: url.pathname, url }, { getConfig: () => ({}), emit: () => {} } as never, seesAll).then((handled) => {
      if (!handled) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => { server.close(); });

describe("pictures a tool call returned", () => {
  it("are stored as files, linked on the call's detail, kept off the stream event and still there after the turn", async () => {
    const id = session("stores");
    const writer = partial.createPartialStreamWriter(id, "stores");
    writer.persist(call("toolu_1"));
    const out = writer.persist(result("toolu_1", { toolImages: [image], toolDetail: { output: "Captured" } }));
    writer.finish();

    expect("toolImages" in out).toBe(false);
    const images = (out.toolDetail as { images?: Array<{ url: string; name: string; mimeType: string; size: number }> }).images!;
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ url: expect.stringMatching(/^\/api\/files\/[0-9a-f-]{36}$/), name: "tool-image.png", mimeType: "image/png", size: PNG.length });
    expect(JSON.stringify(out)).not.toContain(image.data);

    // The row a reload reads carries the same reference.
    const row = registry.getMessages(id).find((m) => m.toolCall === "Read")!;
    expect(row.meta?.tool).toMatchObject({ output: "Captured", images });

    const fileId = images[0].url.split("/").pop()!;
    expect(registry.getFile(fileId)).toMatchObject({ filename: "tool-image.png", mimetype: "image/png", size: PNG.length });
  });

  it("are stored for a result that has no other detail, matched to an open call by tool name", () => {
    const id = session("nameless");
    const writer = partial.createPartialStreamWriter(id, "nameless");
    writer.persist({ type: "tool_use", content: "shot", toolName: "shot" });
    const out = writer.persist({ type: "tool_result", content: "shot", toolName: "shot", toolImages: [image] });
    expect((out.toolDetail as { images?: unknown[] }).images).toHaveLength(1);
  });

  it("are not stored for a result no open call answers", () => {
    const id = session("orphan");
    const writer = partial.createPartialStreamWriter(id, "orphan");
    const out = writer.persist(result("toolu_unknown", { toolImages: [image] }));
    expect(out.toolDetail).toBeUndefined();
    expect("toolImages" in out).toBe(false);
  });

  it("store two same-named pictures under their own names", () => {
    const id = session("twice");
    const writer = partial.createPartialStreamWriter(id, "twice");
    writer.persist(call("a"));
    writer.persist(call("b"));
    const first = writer.persist(result("a", { toolImages: [image] }));
    const second = writer.persist(result("b", { toolImages: [image] }));
    const names = [first, second].map((delta) => (delta.toolDetail as { images: Array<{ name: string; url: string }> }).images[0]);
    expect(names[0].name).not.toBe(names[1].name);
    expect(names[0].url).not.toBe(names[1].url);
  });
});

describe("GET /api/files/:id for a stored picture", () => {
  async function stored(ref: string): Promise<string> {
    const id = session(ref);
    const writer = partial.createPartialStreamWriter(id, ref);
    writer.persist(call("t"));
    const out = writer.persist(result("t", { toolImages: [image] }));
    return (out.toolDetail as { images: Array<{ url: string }> }).images[0].url;
  }

  it("answers as a download by default and as the picture itself with ?inline=1", async () => {
    const url = await stored("route");
    const download = await fetch(`${base}${url}`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toMatch(/^attachment/);

    const inline = await fetch(`${base}${url}?inline=1`);
    expect(inline.status).toBe(200);
    expect(inline.headers.get("content-type")).toBe("image/png");
    expect(inline.headers.get("content-disposition")).toMatch(/^inline/);
    expect(inline.headers.get("x-content-type-options")).toBe("nosniff");
    expect(inline.headers.get("cache-control")).toMatch(/^private/);
    expect((await fetch(`${base}${url}`)).headers.get("cache-control")).toMatch(/^private/);
    expect(inline.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await inline.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("never shows anything but a raster picture inline", async () => {
    const dir = path.join(home, "files", "svg-1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "x.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    registry.insertFile({ id: "svg-1", filename: "x.svg", size: 10, mimetype: "image/svg+xml", path: null });
    fs.mkdirSync(path.join(home, "files", "html-1"), { recursive: true });
    fs.writeFileSync(path.join(home, "files", "html-1", "x.html"), "<script>alert(1)</script>");
    registry.insertFile({ id: "html-1", filename: "x.html", size: 10, mimetype: "text/html", path: null });
    for (const id of ["svg-1", "html-1"]) {
      const res = await fetch(`${base}/api/files/${id}?inline=1`);
      expect(res.headers.get("content-disposition"), id).toMatch(/^attachment/);
    }
  });

  it("serves a file only by its id: a path in the id finds nothing", async () => {
    for (const bad of ["..%2F..%2Fetc%2Fpasswd", "%2Fetc%2Fpasswd", "does-not-exist"]) {
      const res = await fetch(`${base}/api/files/${bad}?inline=1`);
      expect(res.status, bad).toBe(404);
    }
  });
});
