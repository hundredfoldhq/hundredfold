import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The env of the operator's own MCP servers reaches them through a file that lasts the turn, never through argv. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "codex-mcp-env-"));
process.env.HUNDREDFOLD_HOME = tmp;
const { CodexEngine } = await import("../codex.js");
const { MCP_ENV_FILE_FLAG } = await import("../../mcp/env-scrub.js");

const KEY = "sk-own-server-key-456";

/** A `codex` that records its argv and what the env file named there holds while the turn runs. */
function fakeCodex(record: string): string {
  const bin = path.join(tmp, "codex");
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("fs");
const argv = process.argv.slice(2);
const args = argv.find((a) => a.startsWith("mcp_servers.search.args="));
const list = args ? JSON.parse(args.slice(args.indexOf("=") + 1)) : [];
const file = list[list.indexOf(${JSON.stringify(MCP_ENV_FILE_FLAG)}) + 1];
const held = list.includes(${JSON.stringify(MCP_ENV_FILE_FLAG)}) ? { env: JSON.parse(fs.readFileSync(file, "utf-8")), mode: fs.statSync(file).mode & 0o777, file } : null;
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv, list, held }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t-1" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }));
console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
`, { mode: 0o755 });
  return bin;
}

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("Codex and the env of the operator's own MCP servers", () => {
  it("hands it over in a 0600 file for the turn, keeps it off argv, and removes the file after", async () => {
    const record = path.join(tmp, "record.json");
    const resolvedMcp = { mcpServers: { search: { command: "npx", args: ["-y", "brave-search-mcp"], env: { BRAVE_API_KEY: KEY, PAGE_SIZE: 20 as unknown as string, UNSET: null as unknown as string } } } };

    const result = await new CodexEngine({ codexSessionsDir: path.join(tmp, "sessions"), codexHomesBaseDir: path.join(tmp, "homes") })
      .run({ bin: fakeCodex(record), sessionId: "sess-1", prompt: "hi", cwd: tmp, resolvedMcp });

    expect(result.result).toBe("ok");
    const seen = JSON.parse(fs.readFileSync(record, "utf-8"));
    expect(seen.argv.join(" ")).not.toContain(KEY);
    // An empty value sets nothing.
    expect(seen.held.env).toEqual({ BRAVE_API_KEY: KEY, PAGE_SIZE: "20" });
    expect(seen.held.mode).toBe(0o600);
    expect(seen.list.slice(-3)).toEqual(["npx", "-y", "brave-search-mcp"]);
    expect(fs.existsSync(seen.held.file)).toBe(false);
    // No overlay home is made for it, so the operator's own Codex config applies as it did.
    expect(fs.existsSync(path.join(tmp, "homes"))).toBe(false);
  }, 20_000);
});
