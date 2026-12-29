import type { OpencodeSessionConfig, OpencodeV2SessionConfig } from "./opencode-mcp.js";

/**
 * The company tools in a `run` turn's first model request (OpenCode 2 only).
 *
 * OpenCode 2 connects MCP servers in the background and does not wait for them
 * before a request; 1.x does. Server mode waits from outside
 * (`v2WaitMcpReady`), which a one-shot `run` cannot, so a plugin shipped in
 * this package (`assets/opencode/mcp-wait/`) waits from inside. It is listed
 * in the staged config of `run` turns only, with the staged servers' names.
 */
export function withMcpWaitPlugin(
  config: OpencodeSessionConfig | OpencodeV2SessionConfig | undefined,
  assetsDir: string,
  join: (...parts: string[]) => string,
): OpencodeSessionConfig | OpencodeV2SessionConfig | undefined {
  // `mcp.servers` is OpenCode 2's shape; a 1.x config is left as it is.
  const servers = Object.keys((config as OpencodeV2SessionConfig | undefined)?.mcp.servers ?? {});
  if (!config || servers.length === 0) return config;
  const v2 = config as OpencodeV2SessionConfig;
  const entry = { package: `file:${join(assetsDir, "opencode", "mcp-wait", "v2")}`, options: { servers } };
  return { ...v2, plugins: [...(v2.plugins ?? []), entry] };
}
