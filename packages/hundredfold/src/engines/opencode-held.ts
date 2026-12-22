import { logger } from "../shared/logger.js";
import { opencodeToolNames } from "../sessions/held/tools.js";
import { checkHeldAgentPermissions } from "../sessions/held/opencode-check.js";
import type { HeldViolation } from "../sessions/held/failure.js";
import type { HeldTurn } from "../sessions/held/turn.js";
import { record, str } from "./opencode-v2-events.js";
import { sessionRoute, v2Request, v2WaitMcpReady, type V2Endpoint } from "./opencode-v2-api.js";
import { readBackScopedOpencode, type ScopedReadbackExpectation } from "./opencode-scoped-readback.js";

/**
 * opencode's side of the hold (sessions/held). Before each message is posted the gateway reads back what the server has
 * loaded, which must be what the gateway gave it and nothing else (OpenCode 2.6 adds a signed-in Console organisation's
 * configuration, instructions, skills and MCP servers to every server), and then the agent's permissions and the
 * session's own, as one list, and posts only if that holds the session to its tools. The message is also kept from the
 * engine until the gateway's server has handed over its tools. What arrives while a turn is running is found before the
 * next one, not in that turn.
 */

/** `retireServer`: the server itself may not be kept, so the next try starts a fresh one. */
type Fault = Pick<HeldViolation, "kind" | "reason"> & { retireServer?: true };

export interface HeldTiming {
  /** How long the gateway's server has to connect. */
  mcpMs: number;
  /** How long opencode has to load the folder, so that it knows the agent. */
  agentMs: number;
  settleMs: number;
  pollMs: number;
}

/** A held session's server: where the gateway reaches it, and what it may have loaded. */
export type HeldServer = V2Endpoint & { held?: { expect: ScopedReadbackExpectation } };

export const HELD_TIMING: HeldTiming = { mcpMs: 20_000, agentMs: 10_000, settleMs: 1_000, pollMs: 250 };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The agent's rules as the server lists them: it answers `[]` until the folder has loaded. */
async function readAgentRules(server: V2Endpoint, agent: string, timing: HeldTiming): Promise<unknown> {
  const deadline = Date.now() + timing.agentMs;
  for (;;) {
    const listed = await v2Request(server, "GET", "/api/agent").catch(() => []);
    const found = (Array.isArray(listed) ? listed : []).map(record).find((entry) => str(entry?.name) === agent || str(entry?.id) === agent);
    const rules = found?.permissions;
    if (Array.isArray(rules) && rules.length > 0) return rules;
    if (Date.now() > deadline) return undefined;
    await sleep(timing.pollMs);
  }
}

/**
 * Whether this session may be sent its message: the gateway's server has connected, the engine has loaded nothing but
 * what the gateway gave it, and the agent's rules and the session's own hold it to the gateway's tools. Undefined when it may. Throws nothing: what cannot be read is a fault,
 * "missing" when the engine did not answer and "loose" only when an answer was read and is wrong.
 */
export async function checkHeldOpencodeSession(
  server: HeldServer,
  held: HeldTurn,
  sessionId: string,
  agent: string | undefined,
  timing: HeldTiming = HELD_TIMING,
): Promise<Fault | undefined> {
  try {
    const notConnected = await v2WaitMcpReady(server, [held.serverName], { timeoutMs: timing.mcpMs, settleMs: timing.settleMs });
    if (notConnected.length > 0) return { kind: "missing", reason: "the gateway's tools did not reach the engine in time" };
    if (!agent) return { kind: "loose", reason: "the session was not given the held agent" };
    const agentRules = await readAgentRules(server, agent, timing);
    // Read once the gateway's server has connected, which opencode does only when its plugins have loaded, the one that
    // fetches an organisation among them (the agent's rules are listed before that). Judged before the rules are: something loaded
    // from elsewhere (an organisation's agent settings among it) may have changed them, which is this host's doing and
    // not a version of the engine that does not hold.
    const loaded = await readBackHeldServer(server);
    // A warm server keeps what it loaded after the cause has gone.
    if (loaded) return { kind: "missing", reason: loaded, retireServer: true };
    const session = record(await v2Request(server, "GET", sessionRoute(sessionId)));
    const verdict = checkHeldAgentPermissions(agentRules, session?.permissions, opencodeToolNames(held.tools, held.serverName));
    if (verdict.ok) return undefined;
    return { kind: verdict.kind === "slow" ? "missing" : "loose", reason: verdict.reason };
  } catch (err) {
    logger.warn(`Held opencode session ${sessionId}: the hold could not be read back: ${err instanceof Error ? err.message : String(err)}`);
    // An error while reading (a dropped connection, a timeout) is an engine that did not answer, not an answer that was wrong.
    return { kind: "missing", reason: "the session's permissions could not be read" };
  }
}

/** Why this server may not be given a held message for what it has loaded, or undefined. One with nothing to hold it to may not. */
async function readBackHeldServer(server: HeldServer): Promise<string | undefined> {
  if (!server.held) return "what the engine's server may have loaded is not known";
  const fault = await readBackScopedOpencode(server, server.held.expect);
  if (!fault) return undefined;
  logger.warn(`Held opencode server refused: ${fault.reason}`);
  return fault.reason;
}

/** Whether a call to this tool is outside the session's list, a call whose name is not known being taken for one. */
export function toolOutsideList(held: HeldTurn, name: string | undefined): boolean {
  if (name === undefined) return true;
  return !opencodeToolNames(held.tools, held.serverName).includes(name);
}

/**
 * The environment a held server is started with, over the ordinary one: its own home and configuration, the usual data
 * folder. `stagedConfig` is the gateway's own configuration file for this server; an inherited `OPENCODE_CONFIG` is not it.
 */
export function heldServerEnvironment(base: Record<string, string>, own: { home: string; config: string; state: string }, real: { data: string; cache?: string }, stagedConfig?: string): Record<string, string> {
  // The user's other ways of giving opencode configuration go too: a file or folder of it, inline text, permission and skill settings, feature flags.
  const {
    OPENCODE_CONFIG: _file,
    OPENCODE_CONFIG_DIR: _dir,
    OPENCODE_CONFIG_CONTENT: _inline,
    OPENCODE_CLI_CONFIG_CONTENT: _cliInline,
    OPENCODE_PERMISSION: _permission,
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: _skills,
    // 2.6's opt-in features: `home_memory` and `sqlite_fts` reach across every session in the shared data folder.
    OPENCODE_FLAGS: _flags,
    ...kept
  } = base;
  return {
    ...kept,
    HOME: own.home,
    XDG_CONFIG_HOME: own.config,
    XDG_STATE_HOME: own.state,
    XDG_DATA_HOME: real.data,
    // opencode takes its home from this before `HOME`, so an inherited one would bring the skills under it back.
    OPENCODE_TEST_HOME: own.home,
    ...(real.cache ? { XDG_CACHE_HOME: real.cache } : {}),
    ...(stagedConfig ? { OPENCODE_CONFIG: stagedConfig } : {}),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    // OpenCode 2.0.32 reads `OPENCODE_CONFIG_PROJECT_DISABLE ?? OPENCODE_DISABLE_PROJECT_CONFIG`: an inherited first name,
    // even "0" or empty, would win over the second, so both are set.
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
  };
}
