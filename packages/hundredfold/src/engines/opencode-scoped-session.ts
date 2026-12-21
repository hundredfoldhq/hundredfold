import { departmentRecord } from "../gateway/department-registry.js";
import { confineMcpToDepartment } from "../gateway/department-scope/mcp-servers.js";
import { resolvedStageDir } from "../gateway/department-stage/stage.js";
import { getSession } from "../sessions/registry.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import type { ResolvedMcpConfig } from "../shared/types.js";

/**
 * What a local opencode server needs to know to serve a department-scoped session: the department, its stage directory as
 * the engine sees it (the realpath), and the skills its definition lists. The department is the session's own derivation
 * (its binding, else its employee's department), the same one its cwd and turn gate use.
 */
export interface OpencodeScopedSpec {
  department: string;
  stageDir: string;
  skills: string[];
}

/** The session's scope for an opencode server, or undefined for a session that is not department-scoped. */
export function scopedOpencodeSpecFor(sessionId: string | undefined): OpencodeScopedSpec | undefined {
  const department = sessionId ? sessionScopeDepartment(getSession(sessionId)) : null;
  if (!department) return undefined;
  return { department, stageDir: resolvedStageDir(department), skills: [...(departmentRecord(department).definition?.skills ?? [])] };
}

/** The MCP set a scoped server is started with: whatever the turn resolved, held to the department's set once more, so the server's staged config and its read-back derive from one confined list. */
export function confinedScopedMcp(resolvedMcp: ResolvedMcpConfig | undefined, scoped: OpencodeScopedSpec | undefined): ResolvedMcpConfig | undefined {
  return scoped ? confineMcpToDepartment(resolvedMcp, scoped.department) : resolvedMcp;
}
