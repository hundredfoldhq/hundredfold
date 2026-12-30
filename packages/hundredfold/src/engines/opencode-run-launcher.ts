import path from "node:path";
import { localAssetsDir } from "./opencode-command-timeout.js";
import { projectMcpForOpencode } from "./opencode-mcp.js";
import type { OpencodeApi } from "./opencode-version.js";
import type { ResolvedMcpConfig } from "../shared/types.js";

/**
 * The company tools in a `run` turn's first model request (OpenCode 2 only).
 *
 * OpenCode 2 connects MCP servers in the background and does not wait for them
 * before a request; 1.x does. So a 2.x `run` turn is started through a small
 * script (`assets/opencode/run-with-tools.mjs`) that runs the turn against a
 * private server it has waited on, as server mode waits on its own.
 */

/** What starts a turn: a program and its arguments. */
export interface LaunchCommand {
  bin: string;
  args: string[];
}

/** The script in this install; a remote host is sent a copy. */
export function runLauncherSource(): string {
  return path.join(localAssetsDir(), "opencode", "run-with-tools.mjs");
}

/** The launcher for a turn on the gateway's own machine. None on Windows, which cannot signal a process group: a kill there would leave the launcher's children running. */
export function localRunLauncher(api: OpencodeApi, resolvedMcp: ResolvedMcpConfig | undefined): { node: string; script: string; servers: string[] } | undefined {
  if (process.platform === "win32") return undefined;
  return { node: process.execPath, script: runLauncherSource(), servers: mcpServersToAwait(api, resolvedMcp) };
}

/**
 * What says where a local `run` turn works. OpenCode takes that folder from PWD,
 * which otherwise says where the gateway was started. 2.x only: a 1.x `run`
 * resuming a session made elsewhere hangs, so its sessions stay where they are.
 */
export function runFolderEnv(api: OpencodeApi, cwd: string): Record<string, string> {
  return api === 2 ? { PWD: cwd } : {};
}

/** The MCP servers a turn of this API must wait for: none on 1.x, which waits by itself. */
export function mcpServersToAwait(api: OpencodeApi, resolvedMcp: ResolvedMcpConfig | undefined): string[] {
  return api === 2 ? Object.keys(projectMcpForOpencode(resolvedMcp)) : [];
}

/**
 * `command` run through the script at `launcher`, or as it is when there is
 * nothing to wait for, or it is not a `run --standalone`: an operator's own
 * server flags are left to do what they say.
 */
export function throughRunLauncher(command: LaunchCommand, launcher: { node: string; script: string; servers: string[] } | undefined): LaunchCommand {
  const owned = command.args.includes("--standalone") && !command.args.some((arg) => arg === "--server" || arg.startsWith("--server="));
  if (!launcher || launcher.servers.length === 0 || !owned) return command;
  return { bin: launcher.node, args: [launcher.script, JSON.stringify(launcher.servers), command.bin, ...command.args] };
}
