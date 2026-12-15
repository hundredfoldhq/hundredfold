import { describe, expect, it } from "vitest";
import { gatewayGet, handleMcpRequest, type HundredfoldMcpContext, type HundredfoldMcpTool } from "../server.js";

/** A tool result built from an answer that carried the gateway's private-board notice starts with it (FR-077). */

const ctx = (body: unknown): HundredfoldMcpContext => ({
  gatewayUrl: "http://127.0.0.1:7777",
  token: "t",
  fetchFn: (async () => ({ status: 200, text: async () => JSON.stringify(body) })) as unknown as typeof fetch,
});

/** A tool that summarises the answer and keeps none of its keys, as the list and search tools do. */
const summarise: HundredfoldMcpTool = {
  name: "summarise",
  description: "d",
  inputSchema: { type: "object", properties: {} },
  handler: async (_args, context) => ({ count: ((await gatewayGet(context, "/api/work-items")).body as { workItems: unknown[] }).workItems.length }),
};

async function callTool(body: unknown): Promise<string> {
  const reply = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "summarise", arguments: {} } }, [summarise], ctx(body));
  return (reply!.result as { content: Array<{ text: string }> }).content[0].text;
}

describe("the private-board notice on a tool result", () => {
  it("comes first, though the tool drops the answer's keys", async () => {
    const text = await callTool({ privateNotice: "PRIVATE BOARD here", workItems: [1] });
    expect(Object.keys(JSON.parse(text))).toEqual(["privateNotice", "count"]);
  });

  it("is absent from an answer that carried none", async () => {
    expect(JSON.parse(await callTool({ workItems: [] }))).toEqual({ count: 0 });
  });
});
