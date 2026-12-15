import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import { grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * A member's reads of a session that holds private-board content start with the notice (FR-077): the transcript, its
 * pages, the searches that find it and the lists that show its title, through the MCP tools an agent uses.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let identity: typeof import("../../mcp/identity.js");
let mcp: typeof import("../../mcp/server.js");
let held: string;
let plain: string;
let reader: string;
let anchor: string;

const session = (title: string) =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${title}`, employee: "insider", title } as never).id;

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  const db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  mcp = await import("../../mcp/server.js");
  makePrivate(db, "household");
  grantEmployee(db, "household", "insider");
  held = session("private work");
  const item = store.createWorkItem({ title: "ours", department: "household", createdBy: "operator" });
  store.linkSession(item.id, held, "insider");
  anchor = registry.insertMessage(held, "user", "zebra-secret") as unknown as string;
  plain = session("open work");
  registry.insertMessage(plain, "user", "giraffe-open");
  reader = session("reader");
});
afterAll(stopRouteHarness);

const as = () => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: reader,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(reader),
});

/** Run an MCP tool as `reader`, its gateway calls answered by the real routes. */
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
  const fetchFn = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const reply = await call(init.method ?? "GET", pathname + search, undefined, as());
    return {
      status: reply.status,
      text: async () => JSON.stringify(reply.body),
      headers: { get: (header: string) => reply.headers[header.toLowerCase()] ?? null },
    };
  }) as unknown as typeof fetch;
  const ctx = { gatewayUrl: "http://gateway.test", token: "test-token", fetchFn, callerSessionId: reader, sessionCapability: identity.ensureSessionCapability(reader) };
  const answer = await mcp.handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, mcp.buildTools(), ctx);
  return (answer!.result as { content: Array<{ text: string }> }).content[0]!.text;
}

const opensWithNotice = (text: string) => /^\{\s*"privateNotice":\s*"PRIVATE BOARD \\"household\\"/.test(text);

describe("the notice on what sessions hold", () => {
  it("opens every read of a private-board session", async () => {
    const reads = {
      read_session: await tool("read_session", { sessionId: held }),
      search_messages: await tool("search_messages", { query: "zebra-secret", sessionId: held }),
    };
    for (const [name, text] of Object.entries(reads)) expect([name, opensWithNotice(text)], text.slice(0, 300)).toEqual([name, true]);
  });

  it("opens the routes behind them, a list saying it in a header", async () => {
    for (const url of [`/api/sessions/${held}`, `/api/sessions/${held}/messages`, `/api/sessions/${held}/context?message=${anchor}`, `/api/search/messages?q=zebra-secret&sessionId=${held}`]) {
      const { body } = await call("GET", url, undefined, as());
      expect([url, Object.keys(body)[0]]).toEqual([url, "privateNotice"]);
    }
    const list = await call("GET", `/api/sessions?idPrefix=${held.slice(0, 8)}`, undefined, as());
    expect(Array.isArray(list.body)).toBe(true);
    const header = Object.entries(list.headers).find(([key]) => key.endsWith("-private-notice"))?.[1];
    expect(decodeURIComponent(header ?? "")).toMatch(/^PRIVATE BOARD "household"/);
  });

  it("has nothing to open in a search or list that names none, which leaves the session out", async () => {
    for (const text of [await tool("search_sessions", { text: "private work" }), await tool("list_sessions", { scope: "employee", employee: "insider" })]) {
      expect(text).not.toContain(held);
    }
  });

  it("is absent from a session that holds nothing private, and from the app's own reads", async () => {
    expect((await call("GET", `/api/sessions/${plain}`, undefined, as())).body).not.toHaveProperty("privateNotice");
    expect((await call("GET", "/api/search/messages?q=giraffe-open", undefined, as())).body).not.toHaveProperty("privateNotice");
    expect((await call("GET", `/api/sessions/${held}`)).body).not.toHaveProperty("privateNotice");
  });
});
