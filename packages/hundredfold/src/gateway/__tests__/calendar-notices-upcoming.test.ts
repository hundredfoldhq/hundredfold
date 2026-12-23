import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";

/** `GET /api/calendar/notices/upcoming`: what the phone holds for its owner, through the real handler. */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-upcoming-notices-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

type Api = typeof import("../api.js");
let api: Api;
let reg: typeof import("../../sessions/registry.js");
let ctx: import("../api.js").ApiContext;

beforeAll(async () => {
  api = await import("../api.js");
  reg = await import("../../sessions/registry.js");
  const { CalendarNotices } = await import("../../calendar/notices.js");
  const config = { gateway: {}, calendar: { enabled: true }, engines: { default: "claude", claude: { bin: "claude", model: "opus" } }, sessions: {}, hooks: [] };
  ctx = {
    getConfig: () => config, connectors: new Map(), startTime: Date.now(), gatewayAuthToken: "test-token", emit: () => undefined,
    sessionManager: { getEngines: () => new Map(), getEngine: () => undefined, getQueue: () => ({}) },
  } as unknown as import("../api.js").ApiContext;
  ctx.calendarNotices = new CalendarNotices({ config: () => config as never, emit: () => undefined, home: tmpHome });
}, 60_000);
afterAll(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

function get(urlPath: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const req = Object.assign(Readable.from([]), { method: "GET", url: urlPath, headers: { host: "localhost", authorization: "Bearer test-token", ...headers } });
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(s: number) { status = s; return this; },
    setHeader() { return this; },
    end(buf?: Buffer | string) { if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf)); },
  } as unknown as ServerResponse;
  return api.handleApiRequest(req as never, res, ctx).then(() => ({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf-8")) }));
}

describe("/api/calendar/notices/upcoming", () => {
  it("answers the person whose calendar it is, with nothing held for a calendar that asked for no notices", async () => {
    const reply = await get("/api/calendar/notices/upcoming");
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ owner: "@operator", asked: false, notices: [] });
  });

  it("is refused to an agent session, which is no one's notice to hear", async () => {
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:x:notices", employee: "x" });
    const headers = {
      [CALLER_SESSION_HEADER]: session.id,
      [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(session.id),
      [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    };
    const reply = await get("/api/calendar/notices/upcoming", headers);
    expect(reply.status).toBe(403);
    expect(reply.body.code).toBe("calendar_forbidden");
  });
});
