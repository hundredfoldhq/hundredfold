import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { appsDir, home, install, startGateway, TOKEN, writeConfig } from "./apps-api-harness.js";

/** Apps' webhooks (contracts §7b, §9): the one app route open to anyone, and the routes that manage it. */

const builds = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../apps/build.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/build.js")>();
  return {
    ...actual,
    getBuild: (...args: Parameters<typeof actual.getBuild>) => {
      builds.count += 1;
      return actual.getBuild(...args);
    },
  };
});

const APP = `
import { shared } from "@hundredfold/app"
export const seen = shared.list("seen")
export const webhooks = {
  /** A label is out. */
  async printed(req, ctx) {
    await seen.push({ method: req.method, json: req.json ?? null, caller: ctx.caller })
    return { status: 204 }
  },
  async echo(req) { return { headers: { "x-got": req.query.q ?? "" }, body: { body: req.body, headers: req.headers, query: req.query } } },
  async text() { return { status: 201, body: "made" } },
  async bytes() { return { headers: { "Content-Type": "image/png" }, body: new Uint8Array([137, 80, 0, 255]) } },
  async nothing() {},
  async hostile() {
    return {
      headers: {
        "Set-Cookie": "session=1", "Content-Security-Policy": "default-src *", "Clear-Site-Data": '"*"', "Service-Worker-Allowed": "/",
        "Access-Control-Allow-Origin": "*", "X-Accel-Redirect": "/private", "X-Frame-Options": "ALLOWALL", "x-bad": "a\\nb",
        "Content-Type": "text/html", "X-Kept": "yes",
      },
      body: "<script>alert(1)</script>",
    }
  },
  async boom() { throw new Error("the shelf is empty") },
  async leak(req, ctx) {
    ctx.log("got", JSON.stringify(req))
    await ctx.host.notify("got " + req.body)
    throw new Error("cannot use " + req.body)
  },
}
`;

let gateway: Awaited<ReturnType<typeof startGateway>>;
let session: Record<string, string>;

const api = (method: string, url: string, options?: Parameters<typeof gateway.request>[2]) => gateway.request(method, url, options);
const anonymous = { headers: {} };

interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A call as an outside service makes it: no credentials, the body sent as given (in pieces, without a length). */
function send(url: string, options: { method?: string; headers?: Record<string, string>; chunks?: Array<string | Buffer> } = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const request = http.request(`${gateway.base}${url}`, { method: options.method ?? "POST", headers: options.headers, agent: false }, (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part: Buffer) => parts.push(part));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(parts) }));
    });
    // A refused body is not read to its end, so writing the rest of it can fail after the answer is in.
    request.on("error", reject);
    for (const chunk of options.chunks ?? []) request.write(chunk);
    request.end();
  });
}

const pathOf = (url: string) => new URL(url).pathname;

async function address(id: string, name: string): Promise<string> {
  const { body } = await api("GET", `/api/apps/${id}/webhooks`);
  return pathOf(body.find((row: { name: string }) => row.name === name).url);
}

const history = async (id: string, name: string) => (await api("GET", `/api/apps/${id}/webhooks/${name}/calls`)).body as Array<{ id: string; at: number; method: string; status: number; durationMs: number; error?: string }>;

const wholeCall = async (id: string, name: string, callId: string) => (await api("GET", `/api/apps/${id}/webhooks/${name}/calls/${callId}`)).body;

const pushed = async (id: string) => (await api("GET", `/api/apps/${id}/shared/seen`)).body.value as Array<{ method: string; json: unknown; caller: unknown }>;

let count = 0;
/** A fresh app each time, on: its own history, rate window and data. */
async function app(source = APP): Promise<string> {
  const id = `hooked-${++count}`;
  install(id, { "app.ts": source });
  await api("POST", `/api/apps/${id}/enabled`, { body: { enabled: true } });
  return id;
}

beforeAll(async () => {
  gateway = await startGateway();
  const registry = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const id = registry.createSession({ engine: "codex", source: "web", sourceRef: "apps-webhooks" }).id;
  session = { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp", "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! };
});

afterAll(async () => {
  await gateway.close();
});

beforeEach(() => {
  writeConfig();
  gateway.reload();
});

describe("a webhook call", () => {
  it("runs the handler with no login, even where the gateway asks for one", async () => {
    const id = await app();
    const hook = await address(id, "printed");
    const signIn = fs.readFileSync(path.join(home, "config.yaml"), "utf-8").replace("gateway: {}", "gateway:\n  authRequired: true");
    fs.writeFileSync(path.join(home, "config.yaml"), signIn);
    gateway.reload();
    expect((await send(`/api/apps/${id}/webhooks`, { method: "GET" })).status).toBe(401);
    const reply = await send(hook, { chunks: ['{"stepId":"a1"}'] });
    expect([reply.status, reply.body.length]).toEqual([204, 0]);
    expect((await pushed(id)).map(({ method, json, caller }) => ({ method, json, caller }))).toEqual([{ method: "POST", json: { stepId: "a1" }, caller: { kind: "webhook", name: "printed" } }]);
  });

  it("takes any method, and hands over headers, query and the raw body", async () => {
    const id = await app();
    const reply = await send(`${await address(id, "echo")}?q=1&q=2`, { method: "PUT", headers: { "x-sender": "printer" }, chunks: ["not json"] });
    expect(reply.status).toBe(200);
    expect(reply.headers["content-type"]).toBe("application/json");
    expect(reply.headers["x-got"]).toBe("2");
    expect(JSON.parse(reply.body.toString())).toMatchObject({ body: "not json", query: { q: "2" }, headers: { "x-sender": "printer" } });
  });

  // Masking is for what is kept and shown: a signature is checked over what the caller sent.
  it("gives the handler the body and headers exactly as sent, credentials and its own address included", async () => {
    const id = await app();
    const hook = await address(id, "echo");
    const sent = `\uFEFF{ "url": "https://gateway.example${hook}",\r\n  "name": "crème ☕", "n": 1.50 }  \n`;
    const sign = (text: string) => createHmac("sha256", "signing-key").update(text).digest("hex");
    const headers = { authorization: "Bearer hunter2", cookie: "a=hunter2", "x-signature": sign(sent), "x-callback": hook };
    const got = JSON.parse((await send(hook, { headers, chunks: [sent] })).body.toString()) as { body: string; headers: Record<string, string> };
    expect(Buffer.from(got.body).equals(Buffer.from(sent))).toBe(true);
    expect(sign(got.body)).toBe(got.headers["x-signature"]);
    expect(got.headers).toMatchObject(headers);
    const [summary] = await history(id, "echo");
    const kept = await wholeCall(id, "echo", summary!.id);
    expect(kept.headers).toMatchObject({ authorization: "[masked]", cookie: "[masked]", "x-callback": `/hooks/${id}/echo/***` });
    expect(kept.body).toContain(`/hooks/${id}/echo/***`);
  });

  it("sends back a string, bytes or nothing as given", async () => {
    const id = await app();
    const text = await send(await address(id, "text"));
    expect([text.status, text.headers["content-type"], text.body.toString()]).toEqual([201, "text/plain; charset=utf-8", "made"]);
    const bytes = await send(await address(id, "bytes"), { method: "GET" });
    expect([bytes.status, bytes.headers["content-type"], [...bytes.body]]).toEqual([200, "image/png", [137, 80, 0, 255]]);
    expect((await send(await address(id, "nothing"))).status).toBe(204);
  });

  it("lets no reply set a cookie or run as a page of the gateway", async () => {
    const id = await app();
    const reply = await send(await address(id, "hostile"), { headers: { origin: "http://elsewhere.example" } });
    expect(reply.status).toBe(200);
    expect(reply.headers["content-security-policy"]).toBe("sandbox");
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["x-kept"]).toBe("yes");
    for (const name of ["set-cookie", "clear-site-data", "service-worker-allowed", "access-control-allow-origin", "x-accel-redirect", "x-frame-options", "x-bad"]) expect(reply.headers[name]).toBeUndefined();
  });

  it("answers 500 with no detail when the handler throws, and keeps the reason", async () => {
    const id = await app();
    const reply = await send(await address(id, "boom"));
    expect([reply.status, JSON.parse(reply.body.toString())]).toEqual([500, { error: "The webhook failed" }]);
    expect(await history(id, "boom")).toMatchObject([{ status: 500, error: "the shelf is empty", method: "POST" }]);
  });
});

describe("a caller that hangs up", () => {
  it("has its whole request handled all the same", async () => {
    const id = await app();
    const hook = await address(id, "printed");
    const port = Number(new URL(gateway.base).port);
    const request = `POST ${hook} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 7\r\n\r\n{"n":1}`;
    for (let n = 0; n < 10; n++) {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => socket.end(request, () => resolve()));
        socket.on("error", reject);
      });
    }
    await expect.poll(async () => (await history(id, "printed")).length, { timeout: 10_000 }).toBe(10);
    expect(await pushed(id)).toHaveLength(10);
  });
});

describe("a miss", () => {
  /** Everything about a reply but when it was sent. */
  const shape = ({ status, headers, body }: Raw) => ({ status, headers: { ...headers, date: undefined }, body: body.toString() });

  it("answers the same 404 whatever missed, and builds and starts nothing", async () => {
    const id = await app();
    const off = await app();
    const broken = await app();
    const offHook = await address(off, "printed");
    const brokenHook = await address(broken, "printed");
    await api("POST", `/api/apps/${off}/enabled`, { body: { enabled: false } });
    install(broken, { "app.ts": "export const webhooks = makeThem()" });
    await gateway.runtime.refresh([broken]);
    const hook = await address(id, "printed");
    const [, , , , secret] = hook.split("/");

    const before = builds.count;
    const wrong = await send(`/hooks/${id}/printed/${"x".repeat(43)}`);
    expect(shape(wrong)).toMatchObject({ status: 404, body: '{"error":"Not found"}' });
    const misses = [
      `/hooks/nobody/printed/${secret}`,
      `/hooks/${id}/unknown/${secret}`,
      `/hooks/${id}/printed/${secret}/more`,
      `/hooks/${id}/printed`,
      `/hooks/${id}/printed/%E0%A4%A`,
      `/hooks/`,
      offHook,
    ];
    for (const url of misses) expect(shape(await send(url))).toEqual(shape(wrong));
    // A wrong or unknown address is never read; the right one of a broken app is, and may build it again, but starts nothing.
    expect(builds.count).toBe(before);
    expect(shape(await send(brokenHook))).toEqual(shape(wrong));
    for (const unstarted of [off, broken]) expect(fs.existsSync(path.join(home, "app-data", unstarted))).toBe(false);
    expect(await history(id, "printed")).toEqual([]);
  });

  it("leaves nothing behind after a flood of wrong secrets", async () => {
    const id = await app();
    const hook = await address(id, "printed");
    const replies = await Promise.all(Array.from({ length: 200 }, (_, n) => send(`/hooks/${id}/printed/guess-${n}`)));
    expect(new Set(replies.map((reply) => reply.status))).toEqual(new Set([404]));
    expect(await history(id, "printed")).toEqual([]);
    // Nor does it use up the app's cap.
    expect((await send(hook)).status).toBe(204);
  });
});

describe("the limits", () => {
  const megabyte = 1024 * 1024;

  it("refuses a body over 1 MB by the bytes received, chunked ones too", async () => {
    const id = await app();
    const hook = await address(id, "printed");
    const atCap = [Buffer.alloc(megabyte / 2, "a"), Buffer.alloc(megabyte / 2, "a")];
    expect((await send(hook, { chunks: atCap })).status).toBe(204);
    const over = await send(hook, { headers: { "transfer-encoding": "chunked" }, chunks: [...atCap, "a"] });
    expect([over.status, over.headers.connection]).toEqual([413, "close"]);
    expect(await pushed(id)).toHaveLength(1);
    const [refused] = await history(id, "printed");
    expect(refused).toMatchObject({ status: 413, error: "body over 1 MB" });
    expect(await wholeCall(id, "printed", refused!.id)).toMatchObject({ bodyTruncated: true });
  });

  it("takes 60 calls a minute for an app, and records one refusal", async () => {
    const id = await app();
    const printed = await address(id, "printed");
    const nothing = await address(id, "nothing");
    const statuses: number[] = [];
    for (let n = 0; n < 60; n++) statuses.push((await send(n % 2 ? printed : nothing)).status);
    expect(new Set(statuses)).toEqual(new Set([204]));
    const refused = await send(printed);
    expect([refused.status, refused.headers["retry-after"]]).toEqual([429, "60"]);
    expect((await send(printed)).status).toBe(429);
    expect((await history(id, "printed")).filter((call) => call.status === 429)).toHaveLength(1);
    expect(await pushed(id)).toHaveLength(30);
  });
});

describe("the history", () => {
  it("masks Authorization and Cookie, and cuts a body at 64 KB", async () => {
    const id = await app();
    const hook = await address(id, "printed");
    await send(`${hook}?from=printer`, { headers: { authorization: "Bearer hunter2", cookie: "a=hunter2", "cf-access-jwt-assertion": "hunter2", "cf-access-client-secret": "hunter2", "x-sender": "printer" }, chunks: ["é".repeat(40_000)] });
    const [summary] = await history(id, "printed");
    expect(Object.keys(summary!).sort()).toEqual(["at", "durationMs", "id", "method", "status"]);
    const call = await wholeCall(id, "printed", summary!.id);
    expect(call.headers).toMatchObject({ authorization: "[masked]", cookie: "[masked]", "cf-access-jwt-assertion": "[masked]", "cf-access-client-secret": "[masked]", "x-sender": "printer" });
    expect(call.query).toEqual({ from: "printer" });
    expect(call.bodyTruncated).toBe(true);
    expect(Buffer.byteLength(call.body)).toBeLessThanOrEqual(64 * 1024);
    expect(call.body.endsWith("é")).toBe(true);
    expect(JSON.stringify(call)).not.toContain("hunter2");
  });

  it("keeps the last 100 calls of each webhook, for 14 days", async () => {
    const id = await app();
    const { recordCall, listCalls, pruneCalls, HISTORY_MS } = await import("../../apps/webhook-store.js");
    const { initDb } = await import("../../shared/db.js");
    const call = (at: number, name = "printed") => recordCall({ appId: id, name, at, method: "POST", headers: {}, query: {}, body: Buffer.from(String(at)), status: 204, durationMs: 1 });
    const stored = () => initDb().prepare("SELECT COUNT(*) FROM app_webhook_calls WHERE app_id = ?").pluck().get(id);
    const now = Date.now();
    call(now - HISTORY_MS - 1_000);
    expect(stored()).toBe(0);
    for (let n = 0; n < 105; n++) call(now - 200 + n);
    call(now, "nothing");
    expect(stored()).toBe(101);
    expect(listCalls(id, "printed", 100).map((row) => row.at)).toEqual(Array.from({ length: 100 }, (_, n) => now - 96 - n));
    expect((await api("GET", `/api/apps/${id}/webhooks/printed/calls?limit=2`)).body).toHaveLength(2);
    initDb().prepare("UPDATE app_webhook_calls SET at = ? WHERE app_id = ? AND name = 'nothing'").run(now - HISTORY_MS - 1_000, id);
    expect(listCalls(id, "nothing", 100)).toEqual([]);
    pruneCalls();
    expect(stored()).toBe(100);
  });
});

describe("credential headers", () => {
  it("are all masked in the history, under every spelling the gateway accepts, and all reach the handler", async () => {
    const id = await app();
    const hook = await address(id, "echo");
    const { wireHeaderAliases } = await import("../../shared/wire-names.js");
    const { CALLER_SESSION_HEADER, CALLER_SESSION_CAPABILITY_HEADER } = await import("../../mcp/identity.js");
    const { ACT_AS_HEADER, LOCAL_BOOTSTRAP_GRANT_HEADER } = await import("../auth.js");
    const { DELIVERY_ID_HEADER } = await import("../own-delivery.js");
    const names = [
      "authorization", "proxy-authorization", "cookie", "cf-access-jwt-assertion", "cf-access-client-id", "cf-access-client-secret",
      // What the readers of credentials read: each must be on the one list.
      CALLER_SESSION_HEADER, CALLER_SESSION_CAPABILITY_HEADER, ACT_AS_HEADER, LOCAL_BOOTSTRAP_GRANT_HEADER, DELIVERY_ID_HEADER,
      ...["session-capability", "caller-session", "bootstrap-grant", "hook-secret", "act-as", "delivery"].flatMap((suffix) => wireHeaderAliases(suffix)),
    ];
    const headers = Object.fromEntries(names.map((name) => [name, "hunter2"]));
    const got = JSON.parse((await send(hook, { headers })).body.toString()) as { headers: Record<string, string> };
    expect(got.headers).toMatchObject(headers);
    const [summary] = await history(id, "echo");
    const kept = await wholeCall(id, "echo", summary!.id);
    expect(kept.headers).toMatchObject(Object.fromEntries(names.map((name) => [name, "[masked]"])));
    expect(JSON.stringify(kept)).not.toContain("hunter2");
  });
});

describe("the secret", () => {
  it("is in no log line, notice or history row, even when the caller sends it back", async () => {
    const id = await app();
    const hook = await address(id, "leak");
    const secret = hook.split("/").at(-1)!;
    const { configureLogger } = await import("../../shared/logger.js");
    const { events } = await import("./apps-api-harness.js");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    configureLogger({ stdout: true, file: false, level: "debug" });
    events.length = 0;
    try {
      expect((await send(`${hook}?again=${secret}`, { headers: { "x-hook": secret }, chunks: [`https://gateway.example${hook}`] })).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(lines.filter((line) => line.includes(`[app:${id}] got`))).toHaveLength(1);
    expect(lines.filter((line) => line.includes(`webhook "leak" failed`))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(secret);
    expect(events.filter((event) => event.event === "app:notice")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(secret);
    const [summary] = await history(id, "leak");
    expect(summary!.error).toBe("cannot use https://gateway.example/hooks/" + id + "/leak/***");
    expect(JSON.stringify([summary, await wholeCall(id, "leak", summary!.id)])).not.toContain(secret);
  });

  it("stops working the moment it is rotated, and only the operator may rotate it", async () => {
    const id = await app();
    const old = await address(id, "printed");
    expect((await api("POST", `/api/apps/${id}/webhooks/printed/rotate`, { headers: session })).status).toBe(403);
    expect((await api("POST", `/api/apps/${id}/webhooks/printed/rotate`, anonymous)).status).toBe(403);
    const rotated = await api("POST", `/api/apps/${id}/webhooks/printed/rotate`);
    expect(rotated.body).toEqual({ name: "printed", url: expect.stringMatching(new RegExp(`^${gateway.base}/hooks/${id}/printed/[A-Za-z0-9_-]{43}$`)) });
    expect((await send(old)).status).toBe(404);
    expect((await send(pathOf(rotated.body.url))).status).toBe(204);
    expect((await api("POST", `/api/apps/${id}/webhooks/unknown/rotate`)).status).toBe(404);
  });

  it("is checked again once the body is in, so a slow upload does not outlive a rotation", async () => {
    const id = await app();
    const old = await address(id, "printed");
    const request = http.request(`${gateway.base}${old}`, { method: "POST", agent: false });
    const answered = new Promise<number>((resolve, reject) => {
      request.on("response", (response) => resolve(response.resume().statusCode!));
      request.on("error", reject);
    });
    request.write("half");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await api("POST", `/api/apps/${id}/webhooks/printed/rotate`);
    request.end("the rest");
    expect(await answered).toBe(404);
    expect(await pushed(id)).toEqual([]);
  });

  it("answers nothing once a purge has begun, though the purge is still waiting on the app", async () => {
    const id = await app(`${APP}\nexport const background = { async start() { await new Promise(() => {}) } }`);
    const old = await address(id, "printed");
    await send(old);
    const purge = api("DELETE", `/api/apps/${id}/data`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const late = await send(old);
    expect((await purge).status).toBe(204);
    expect(late.status).toBe(404);
    expect(await history(id, "printed")).toEqual([]);
    expect(await pushed(id)).toEqual([]);
    // The purge waits out the task's whole stop.
  }, 30_000);

  it("is hidden whole before a long line is cut", async () => {
    const id = await app(`export const webhooks = {
  async long(req, ctx) { ctx.log(req.body) },
  async thrown(req) { throw { data: req.body } },
}`);
    const long = await address(id, "long");
    const thrown = await address(id, "thrown");
    const { configureLogger } = await import("../../shared/logger.js");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    configureLogger({ stdout: true, file: false, level: "debug" });
    try {
      // Each secret straddles the place its line used to be cut.
      await send(long, { chunks: ["x".repeat(8_000 - 20), long.split("/").at(-1)!] });
      await send(thrown, { chunks: ["x".repeat(470), thrown.split("/").at(-1)!] });
    } finally {
      spy.mockRestore();
    }
    for (const hook of [long, thrown]) expect(lines.join("\n")).not.toContain(hook.split("/").at(-1)!.slice(0, 12));
    expect(lines.filter((line) => line.includes("***"))).not.toHaveLength(0);
  });

  it("goes with the app's data, so the addresses change", async () => {
    const id = await app();
    const old = await address(id, "printed");
    await send(old);
    expect((await api("DELETE", `/api/apps/${id}/data`)).status).toBe(204);
    expect((await send(old)).status).toBe(404);
    expect(await history(id, "printed")).toEqual([]);
    expect(await address(id, "printed")).not.toBe(old);
  });
});

describe("the webhook routes", () => {
  it("list addresses and calls to the operator and to a session, and to no one else", async () => {
    const id = await app();
    await send(await address(id, "printed"));
    const [summary] = await history(id, "printed");
    const routes = [`/api/apps/${id}/webhooks`, `/api/apps/${id}/webhooks/printed/calls`, `/api/apps/${id}/webhooks/printed/calls/${summary!.id}`];
    for (const url of routes) {
      expect((await api("GET", url, { headers: session })).status).toBe(200);
      expect((await api("GET", url, anonymous)).status).toBe(403);
    }
    const rows = (await api("GET", routes[0]!)).body;
    expect(rows.find((row: { name: string }) => row.name === "printed")).toEqual({ name: "printed", help: "A label is out.", url: expect.any(String), createdAt: expect.any(Number) });
    expect(rows.find((row: { name: string }) => row.name === "text")).toMatchObject({ help: "" });
    expect((await api("GET", `/api/apps/nobody/webhooks`)).status).toBe(404);
    expect((await api("GET", `/api/apps/${id}/webhooks/unknown/calls`)).status).toBe(404);
    expect((await api("GET", `/api/apps/${id}/webhooks/printed/calls/nothing`)).status).toBe(404);
  });

  it("still show the history and take a rotation when the app no longer loads", async () => {
    const id = await app();
    await send(await address(id, "printed"));
    install(id, { "app.ts": "export const webhooks = makeThem()" });
    await gateway.runtime.refresh([id]);
    expect((await api("GET", `/api/apps/${id}/webhooks`)).body).toEqual([]);
    expect(await history(id, "printed")).toHaveLength(1);
    expect((await api("POST", `/api/apps/${id}/webhooks/printed/rotate`)).status).toBe(200);
    expect(fs.existsSync(path.join(appsDir, id))).toBe(true);
  });
});
