import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { install, startGateway, TOKEN } from "./apps-api-harness.js";

/** The `apps` part of global search (contract §9) and who gets it (research R10), through the gateway's handler. */

const PANTRY = `
export const meta = { name: "Pantry" }
export async function search(query) { return [{ id: "rice", title: "rice for " + query, path: "//host.example" }] }
`;

let gateway: Awaited<ReturnType<typeof startGateway>>;
let session: Record<string, string>;

const search = async (query: string, headers?: Record<string, string>) => (await gateway.request("GET", `/api/search/global?${query}`, { headers })).body;
const found = [{ appId: "pantry", name: "Pantry", results: [{ id: "rice", title: "rice for ric" }] }];

beforeAll(async () => {
  gateway = await startGateway();
  const registry = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const id = registry.createSession({ engine: "codex", source: "web", sourceRef: "apps-search" }).id;
  session = { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp", "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! };
  install("pantry", { "app.ts": PANTRY });
  await gateway.request("POST", "/api/apps/pantry/enabled", { body: { enabled: true } });
  await gateway.runtime.list();
  // The first search starts the worker, which can take longer than the budget on a busy host.
  for (let i = 0; i < 30 && (await search("q=ric")).apps.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
}, 40_000);

afterAll(async () => {
  await gateway.close();
});

describe("global search", () => {
  it("has app results beside the other groups for the operator and for a session", async () => {
    for (const headers of [undefined, session]) {
      const body = await search("q=ric", headers);
      expect(body.apps).toEqual(found);
      expect(Object.keys(body)).toEqual(["query", "parsed", "results", "counts", "truncated", "apps"]);
    }
  });

  it.each<[string, Record<string, string>]>([
    ["an unidentified tool", { authorization: `Bearer ${TOKEN}`, "x-hundredfold-tool-call": "hundredfold-mcp" }],
    ["a caller with no credential", {}],
  ])("gives %s no app results", async (_who, headers) => {
    const reply = await gateway.request("GET", "/api/search/global?q=ric", { headers });
    expect(reply.body?.apps ?? []).toEqual([]);
  });

  it("has none when the search is narrowed to one kind", async () => {
    expect((await search("q=ric&scope=todo")).apps).toEqual([]);
  });
});
