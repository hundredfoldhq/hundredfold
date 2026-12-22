import fs from "node:fs";
import path from "node:path";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import type { McpServerStdioConfig, ResolvedMcpConfig } from "../shared/types.js";
import { isBuiltinMcpName } from "./builtin-name.js";
import { withLauncherEnvFile } from "./env-scrub.js";

/** The start of a turn's directory name under `tmp/mcp/<session>`; the boot sweep (mcp/resolver.ts) removes what a killed gateway left. */
export const MCP_ENV_DIR_PREFIX = "env-";

/**
 * A server's env for an engine whose only other way to set it is argv, which anyone on the machine can read: each
 * server's env goes to a 0600 file, and the launcher already wrapping the server reads it (mcp/scrub-entry.ts). The
 * operator's own engine config is left alone. The files are the turn's: `cleanup` removes them.
 */
export function stageMcpEnvFiles(
  resolvedMcp: ResolvedMcpConfig | undefined,
  sessionId: string,
  argvSafeKeys: ReadonlySet<string>,
): { resolvedMcp: ResolvedMcpConfig | undefined; cleanup: () => void } {
  const needing = (Object.entries(resolvedMcp?.mcpServers ?? {}) as Array<[string, McpServerStdioConfig]>).filter(([name, spec]) =>
    !isBuiltinMcpName(name) && Boolean(spec.command) && Object.keys(spec.env ?? {}).some((key) => !argvSafeKeys.has(key)));
  if (needing.length === 0) return { resolvedMcp, cleanup: () => {} };

  const sessionDir = path.join(HUNDREDFOLD_HOME, "tmp", "mcp", sessionId.replace(/[^A-Za-z0-9_.-]/g, "_"));
  fs.mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  // A directory per turn: one that ends late must not take the next one's files with it.
  const dir = fs.mkdtempSync(path.join(sessionDir, MCP_ENV_DIR_PREFIX));
  const servers = { ...resolvedMcp!.mcpServers };
  needing.forEach(([name, spec], index) => {
    // A key written with no value in config.yaml sets nothing, and the rest are strings to a process.
    const env = Object.fromEntries(Object.entries(spec.env!).filter(([, value]) => value != null).map(([key, value]) => [key, String(value)]));
    const file = path.join(dir, `${index}.json`);
    fs.writeFileSync(file, JSON.stringify(env), { mode: 0o600 });
    servers[name] = withLauncherEnvFile(spec, file);
  });
  return { resolvedMcp: { ...resolvedMcp!, mcpServers: servers }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
