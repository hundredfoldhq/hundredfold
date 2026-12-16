import { describe, expect, it } from "vitest";
import { MAIN_AGENT_SENTINEL } from "../../../engines/main-agent-sentinel.js";
import { checkHeldClaudeRequest } from "../claude-check.js";

const TOOLS = ["mcp__hundredfold__held_check"];
const body = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
const marked = { system: [{ type: "text", text: `persona\n\n${MAIN_AGENT_SENTINEL}` }] };
const named = (...names: string[]) => ({ tools: names.map((name) => ({ name })) });
const check = (value: unknown, url = "/v1/messages") => checkHeldClaudeRequest(url, body(value), TOOLS);

describe("the check of each request a held Claude Code session sends", () => {
  it("passes a marked request with exactly the session's tools", () => {
    expect(check({ ...marked, ...named(...TOOLS) })).toEqual({ ok: true });
  });

  it("calls a marked request with one more tool loose", () => {
    expect(check({ ...marked, ...named(...TOOLS, "OneMore") })).toMatchObject({ ok: false, kind: "loose" });
    expect(check({ ...marked, ...named("OtherTool") })).toMatchObject({ ok: false, kind: "loose" });
  });

  it("calls a marked request with fewer tools, or none at all, missing", () => {
    expect(check({ ...marked, tools: [] })).toMatchObject({ ok: false, kind: "missing" });
    expect(check({ ...marked })).toMatchObject({ ok: false, kind: "missing" });
    expect(checkHeldClaudeRequest("/v1/messages", body({ ...marked, ...named(...TOOLS) }), [...TOOLS, "mcp__hundredfold__another"])).toMatchObject({ ok: false, kind: "missing" });
  });

  it("passes an unmarked request only with no tools", () => {
    expect(check({ system: "the engine's own", messages: [] })).toEqual({ ok: true });
    expect(check({ system: "the engine's own", tools: [] })).toEqual({ ok: true });
    expect(check({ system: "the engine's own", ...named(...TOOLS) })).toMatchObject({ ok: false, kind: "loose" });
  });

  it("refuses a request that cannot be read, or whose tool list cannot", () => {
    expect(checkHeldClaudeRequest("/v1/messages", Buffer.from("not json"), TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(checkHeldClaudeRequest("/v1/messages", Buffer.from("[]"), TOOLS)).toMatchObject({ ok: false, kind: "loose" });
    expect(check({ ...marked, tools: "list" })).toMatchObject({ ok: false, kind: "loose" });
    expect(check({ ...marked, tools: [{ name: 3 }] })).toMatchObject({ ok: false, kind: "loose" });
    expect(check({ system: "x", tools: [{}] })).toMatchObject({ ok: false, kind: "loose" });
  });

  it("looks only at the route that runs a model", () => {
    expect(check({ tools: [{ name: "OtherTool" }] }, "/api/oauth/usage")).toEqual({ ok: true });
    expect(check({ ...marked, tools: [] }, "/v1/messages?beta=true")).toMatchObject({ ok: false, kind: "missing" });
  });
});
