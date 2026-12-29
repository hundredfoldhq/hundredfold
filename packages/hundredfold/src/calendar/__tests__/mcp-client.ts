import { call } from "../../gateway/__tests__/todo-route-harness.js";
import type { HundredfoldMcpTool } from "../../mcp/toolkit.js";

/**
 * An MCP client whose tools' gateway calls are answered by the real routes, as one session. `said` is the result's text,
 * which opens with "Error: " when the tool failed. `beforeSend` runs as each request goes out, where a test changes what the tool read.
 */
export async function mcpClient(sessionId: string, tools?: HundredfoldMcpTool[], beforeSend?: (method: string, pathname: string) => void) {
  const identity = await import("../../mcp/identity.js");
  const mcp = await import("../../mcp/server.js");
  const belt = tools ?? mcp.buildTools({ calendarEnabled: true });
  const sent: string[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push(`${init.method} ${pathname}`);
    beforeSend?.(init.method ?? "GET", pathname);
    // Node's own fetch sends a body's length, by which a route that may take none knows there is one.
    const headers = { ...(init.headers as Record<string, string>), ...(init.body ? { "content-length": String(String(init.body).length) } : {}) };
    const reply = await call(init.method ?? "GET", pathname + search, body, headers);
    return {
      status: reply.status,
      text: async () => JSON.stringify(reply.body),
      headers: { get: (header: string) => reply.headers[header.toLowerCase()] ?? null },
    };
  }) as unknown as typeof fetch;
  const ctx = {
    gatewayUrl: "http://gateway.test", token: "test-token", fetchFn, callerSessionId: sessionId,
    sessionCapability: identity.ensureSessionCapability(sessionId),
  };
  const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const reply = await mcp.handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, belt, ctx);
    return (reply!.result as { content: Array<{ text: string }> }).content[0]!.text;
  };
  return { tool, calendar: (args: Record<string, unknown>) => tool("calendar", args), sent };
}

export type McpClient = Awaited<ReturnType<typeof mcpClient>>;
