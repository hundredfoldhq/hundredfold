import { describe, it, expect, beforeAll } from "vitest";
import { seesAll } from "./sees-all.js";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-att-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Files = typeof import("../files.js");
type Reg = typeof import("../../sessions/registry.js");

let files: Files;
let reg: Reg;

beforeAll(async () => {
  reg = await import("../../sessions/registry.js");
  files = await import("../files.js");
  (await import("../../shared/db.js")).initDb();
  // Seed a session to attach to.
  const db = (await import("../../shared/db.js")).initDb();
  db.prepare(
    "INSERT INTO sessions (id, engine, source, source_ref, status, created_at, last_activity) VALUES ('sess-att','claude','web','web:sess-att','idle','t','t')",
  ).run();
});

// Minimal fake req/res + context so we can drive the handler without a live server.
function fakeReq(body: string, contentType: string): import("node:http").IncomingMessage {
  const r = Readable.from([Buffer.from(body)]) as unknown as import("node:http").IncomingMessage;
  (r as unknown as { headers: Record<string, string> }).headers = {
    "content-type": contentType,
    authorization: "Bearer test-token",
  };
  return r;
}

function fakeRes() {
  const out: { status?: number; body?: string } = {};
  const res = {
    writeHead(status: number) { out.status = status; return res; },
    end(body?: string) { out.body = body; return res; },
  } as unknown as import("node:http").ServerResponse;
  return { res, out };
}

function fakeContext(events: Array<{ event: string; payload: unknown }>) {
  return {
    emit: (event: string, payload: unknown) => events.push({ event, payload }),
    getConfig: () => ({}),
    gatewayAuthToken: "test-token",
    hundredfoldHome: tmp,
  } as unknown as import("../api.js").ApiContext;
}

describe("handleSessionAttachment (JSON path mode)", () => {
  it("stores a session-scoped file, inserts an assistant message with media, and emits session:attachment", async () => {
    // Create a source file the "agent" produced.
    const src = path.join(tmp, "chart.png");
    fs.writeFileSync(src, Buffer.from("PNGDATA"));

    const events: Array<{ event: string; payload: unknown }> = [];
    const { res, out } = fakeRes();
    await files.handleSessionAttachment(
      fakeReq(JSON.stringify({ path: src, text: "the chart" }), "application/json"),
      res,
      "sess-att",
      fakeContext(events),
      seesAll,
      { kind: "operator" },
    );

    expect(out.status).toBe(201);
    const payload = JSON.parse(out.body!);
    expect(payload.media.type).toBe("image");
    expect(payload.media.url).toMatch(/^\/api\/files\//);

    // message persisted with media
    const msgs = reg.getMessages("sess-att");
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe("assistant");
    expect(last.content).toBe("the chart");
    expect(last.media?.[0].type).toBe("image");

    // file copied into the date-bucketed uploads dir, and servable by the guard
    const stored = payload.path as string;
    expect(files.isServablePath(stored)).toBe(true);
    expect(fs.existsSync(stored)).toBe(true);

    // WS event emitted for the UI
    const attach = events.find((e) => e.event === "session:attachment");
    expect(attach).toBeTruthy();
    expect((attach!.payload as { sessionId: string }).sessionId).toBe("sess-att");

    // "PNGDATA" is not a PNG, so nothing measured it and the descriptor says so
    // by omission rather than by a pair of empty numbers.
    expect("width" in payload.media).toBe(false);
  });

  it("carries the image's displayed size onto the message and the emitted event", async () => {
    const sharp = (await import("sharp")).default;
    const src = path.join(tmp, "portrait.png");
    fs.writeFileSync(
      src,
      await sharp(Buffer.alloc(600 * 1200 * 3), { raw: { width: 600, height: 1200, channels: 3 } }).png().toBuffer(),
    );

    const events: Array<{ event: string; payload: unknown }> = [];
    const { res, out } = fakeRes();
    await files.handleSessionAttachment(
      fakeReq(JSON.stringify({ path: src, text: "the portrait" }), "application/json"),
      res,
      "sess-att",
      fakeContext(events),
      seesAll,
      { kind: "operator" },
    );

    expect(out.status).toBe(201);
    expect(JSON.parse(out.body!).media).toMatchObject({ width: 600, height: 1200 });

    const msgs = reg.getMessages("sess-att");
    expect(msgs[msgs.length - 1].media?.[0]).toMatchObject({ width: 600, height: 1200 });

    const attach = events.find((e) => e.event === "session:attachment")!;
    expect((attach.payload as { media: Array<Record<string, unknown>> }).media[0]).toMatchObject({
      width: 600,
      height: 1200,
    });
  });

  it("rejects a JSON body with no source", async () => {
    const { res, out } = fakeRes();
    await files.handleSessionAttachment(
      fakeReq(JSON.stringify({ text: "nope" }), "application/json"),
      res,
      "sess-att",
      fakeContext([]),
      seesAll,
      { kind: "operator" },
    );
    expect(out.status).toBe(400);
  });
});

function multipartUpload(filename: string, bytes: Buffer): import("node:http").IncomingMessage {
  const boundary = "audio-clip-boundary";
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      "utf8",
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, "ascii"),
  ]);
  const req = Readable.from([payload]) as unknown as import("node:http").IncomingMessage;
  (req as unknown as { headers: Record<string, string> }).headers = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "content-length": String(payload.length),
    authorization: "Bearer test-token",
  };
  return req;
}

describe("handleSessionAttachment (multipart audio clips)", () => {
  it.each(["voice.m4a", "voice.ogg", "voice.aac", "voice.opus"])(
    "stores %s as audio and emits an audio media descriptor",
    async (filename) => {
      const events: Array<{ event: string; payload: unknown }> = [];
      const { res, out } = fakeRes();
      await files.handleSessionAttachment(
        multipartUpload(filename, Buffer.from("AUDIODATA")),
        res,
        "sess-att",
        fakeContext(events),
        seesAll,
        { kind: "operator" },
      );

      expect(out.status).toBe(201);
      const payload = JSON.parse(out.body!);
      expect(payload.mimetype).toMatch(/^audio\//);
      expect(payload.media).toMatchObject({ type: "audio", name: filename, mimeType: payload.mimetype });

      const msgs = reg.getMessages("sess-att");
      expect(msgs[msgs.length - 1].media?.[0]).toMatchObject({ type: "audio", mimeType: payload.mimetype });

      const attach = events.find((e) => e.event === "session:attachment");
      expect((attach!.payload as { media: Array<Record<string, unknown>> }).media[0]).toMatchObject({
        type: "audio",
        mimeType: payload.mimetype,
      });
    },
  );

  it("leaves existing non-audio extensions on their current types", async () => {
    const { res, out } = fakeRes();
    await files.handleSessionAttachment(
      multipartUpload("clip.webm", Buffer.from("WEBMDATA")),
      res,
      "sess-att",
      fakeContext([]),
      seesAll,
      { kind: "operator" },
    );
    expect(out.status).toBe(201);
    const payload = JSON.parse(out.body!);
    expect(payload.mimetype).toBe("video/webm");
    expect(payload.media.type).toBe("video");
  });
});
