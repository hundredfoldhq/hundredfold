import type { Employee, HundredfoldConfig, ResolvedMcpConfig, Session } from "../shared/types.js";
import { attachSessionIdentity } from "../mcp/identity.js";
import { departmentMcpEnv } from "../gateway/department-scope/session-env.js";
import { confineMcpToDepartment } from "../gateway/department-scope/mcp-servers.js";
import { logger } from "../shared/logger.js";
import { MEMORY_TOOL_ENV, memoryOn } from "../shared/memory-config.js";
import { getSession } from "./registry.js";
import { confineRunEmployee } from "../calendar/runs/confine.js";
import { sessionScopeDepartment } from "./session-scope.js";
import { scopedDepartmentOf } from "../work-items/department-scope.js";
import { builtinMcpServerName } from "../mcp/builtin-name.js";
import { getHold, isHeldSession } from "./held/held-sessions.js";
import { HELD_TOOLS_ENV } from "../mcp/toolsets.js";
import { ANNOUNCE_TOOLS_ENV } from "../mcp/held-handover.js";
import { buildHundredfoldServerSpec, isMcpCapableEngine, resolveMcpServers } from "../mcp/resolver.js";

export interface EngineRunMcp {
  resolvedMcp?: ResolvedMcpConfig;
}

/**
 * The MCP set a turn runs with. Nothing is written to disk here: the Claude engine writes its `--mcp-config` file when
 * it starts a process on this machine, so a turn refused before that leaves no server keys behind.
 */
export function resolveEngineRunMcp(opts: {
  config: HundredfoldConfig;
  employee?: Employee;
  engine: string;
  sessionId: string;
}): EngineRunMcp {
  if (!isMcpCapableEngine(opts.engine)) return {};

  // A department-scoped session gets `hundredfold` and only the instance servers its
  // department allow-lists. The session's department (its binding, else its own
  // employee's scope) decides, and failing that the scope of the employee this
  // turn runs as: a session record with neither must not lift the confinement.
  const department = sessionScopeDepartment(getSession(opts.sessionId)) ?? scopedDepartmentOf(opts.employee?.name);
  // A purpose-built toolset is the turn's entire MCP surface: no custom server,
  // no company belt, and no attachment gate, which decides the belt alone. The
  // server keeps the built-in name so it is bound to the session like the belt.
  const mcpConfig = opts.employee?.toolset
    ? { mcpServers: { [builtinMcpServerName(opts.config)]: buildHundredfoldServerSpec(opts.employee.toolset) } }
    : confinedForDepartment(resolveMcpServers(opts.config.mcp, opts.employee, opts.engine, builtinMcpServerName(opts.config)), department, opts.employee);
  if (Object.keys(mcpConfig.mcpServers).length === 0) return {};

  // A department-scoped session's server offers the scoped tool profile and holds file paths to its roots.
  const env = { ...departmentMcpEnv(opts.sessionId), ...memoryEnv(opts.config, department), ...announceEnv(opts), ...heldEnv(opts.sessionId) };
  return { resolvedMcp: attachSessionIdentity(mcpConfig, opts.sessionId, env) };
}

/** A scoped session's server may be on a host that is given no config.yaml, so it is told that memory is on. */
function memoryEnv(config: HundredfoldConfig, department: string | null): Record<string, string> {
  return department && memoryOn(config) ? { [MEMORY_TOOL_ENV]: "1" } : {};
}

/** A held session's server is told what is on its row, and serves no other tool (mcp/toolsets.ts). */
function heldEnv(sessionId: string): Record<string, string> {
  const hold = getHold(sessionId);
  return hold ? { [HELD_TOOLS_ENV]: hold.tools.join(",") } : {};
}

/** Has the server say when the engine has its tools, for a session whose message waits for them (sessions/held/handover.ts). */
function announceEnv({ sessionId, engine, employee }: { sessionId: string; engine: string; employee?: Employee }): Record<string, string> {
  const waits = isHeldSession(sessionId) || (engine === "claude" && employee?.toolset !== undefined);
  return waits ? { [ANNOUNCE_TOOLS_ENV]: "1" } : {};
}

/** Confine to the department, naming any server the employee's own `mcp` list asked for that the department does not allow. */
function confinedForDepartment(resolved: ResolvedMcpConfig, department: string | null, employee: Employee | undefined): ResolvedMcpConfig {
  const confined = confineMcpToDepartment(resolved, department);
  if (department && Array.isArray(employee?.mcp)) {
    for (const name of employee.mcp) {
      if (resolved.mcpServers[name] && !confined.mcpServers[name]) {
        logger.warn(`Agent ${employee.name} requests MCP server "${name}" but department "${department}" does not allow it (add it to the department's mcp list)`);
      }
    }
  }
  return confined;
}

/**
 * The MCP set a turn of `session` would run with, outside a turn.
 *
 * For the opencode terminal view, which may start the session's server before
 * any turn has: that server has to carry exactly the MCP set the next turn
 * will ask for, or the turn replaces it (and the view with it). So this makes
 * the same call `preflightTurn` makes.
 */
export function resolveSessionEngineMcp(opts: {
  config: HundredfoldConfig;
  session: Pick<Session, "id">;
  employee?: Employee;
  engine: string;
}): EngineRunMcp {
  const session = getSession(opts.session.id);
  return resolveEngineRunMcp({
    config: opts.config,
    employee: session ? confineRunEmployee(session, opts.employee) : opts.employee,
    engine: opts.engine,
    sessionId: opts.session.id,
  });
}
