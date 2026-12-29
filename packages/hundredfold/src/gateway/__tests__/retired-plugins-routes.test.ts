import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { home, startGateway, TOKEN } from "./apps-api-harness.js";

/** What is left of plugins over HTTP: nothing at their old addresses, and the one notice Settings shows. */

const NOTICE = "/api/notices/plugins-removed";
let gateway: Awaited<ReturnType<typeof startGateway>>;
let session: Record<string, string>;

beforeAll(async () => {
  gateway = await startGateway();
  const registry = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const id = registry.createSession({ engine: "codex", source: "web", sourceRef: "notices" }).id;
  session = { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp", "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! };
});

afterAll(async () => {
  await gateway.close();
});

describe("the old plugin routes", () => {
  it.each([
    ["GET", "/api/plugins"],
    ["GET", "/api/plugins/inbox-demo/client"],
    ["GET", "/api/plugins/inbox-demo/events"],
    ["GET", "/api/plugins/inbox-demo/messages"],
    ["POST", "/api/plugins/rescan"],
    ["POST", "/api/plugins/inbox-demo/enabled"],
    ["POST", "/api/plugins/inbox-demo/reveal"],
  ])("answer %s %s as any unknown route does", async (method, url) => {
    const unknown = await gateway.request(method, "/api/no-such-route");
    const reply = await gateway.request(method, url);
    expect(reply.status).toBe(404);
    expect(reply.body).toEqual(unknown.body);
  });
});

describe("the notice that plugins no longer load", () => {
  it("is not pending where there never were any", async () => {
    const reply = await gateway.request("GET", NOTICE);
    expect(reply.status).toBe(200);
    expect(reply.body.pending).toBe(false);
  });

  it("is pending once they were found, and the operator alone dismisses it, for good", async () => {
    fs.mkdirSync(path.join(home, "plugins", "inbox-demo"), { recursive: true });
    const { retirePlugins } = await import("../../shared/retired-plugins.js");
    retirePlugins(home);
    expect((await gateway.request("GET", NOTICE)).body).toEqual({ pending: true, docsUrl: expect.stringContaining("docs/apps.md") });

    expect((await gateway.request("DELETE", NOTICE, { headers: session })).status).toBe(403);
    expect((await gateway.request("GET", NOTICE)).body.pending).toBe(true);

    expect((await gateway.request("DELETE", NOTICE)).body.pending).toBe(false);
    retirePlugins(home);
    expect((await gateway.request("GET", NOTICE)).body.pending).toBe(false);
  });
});
