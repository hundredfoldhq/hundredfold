import { prepareDepartmentStage } from "../../gateway/department-stage/stage.js";
import type { Session } from "../../shared/types.js";
import { scopedClaudeProblem } from "../../shared/claude-md-excludes.js";
import { resolveBin } from "../../shared/resolve-bin.js";
import { SCOPED_ENGINES_PHRASE, scopedEngineAllowed } from "../../shared/scoped-engines.js";
import { lostBindingReason } from "../../work-items/department-scope.js";
import { sessionScopeDepartment } from "../session-scope.js";

/**
 * The department-scope gates on a turn (FR-008, FR-020, FR-026): no turn starts in a
 * session whose department binding is lost, a scoped session runs only on the claude or opencode
 * engine, whatever a spawn, delegation or fallback asked for, and it starts only once
 * its stage directory is in place: it never falls back to the Hundredfold home. For a session on
 * a remote host that is the host's copy, which the remote staging prepares.
 */
export function refuseScopedTurn(session: Session, engineOverride: string | undefined, remote = false, claudeBin = "claude"): string | undefined {
  const department = sessionScopeDepartment(session);
  if (!department) return undefined;
  const lost = lostBindingReason(session);
  if (lost) return `This department-scoped session cannot start a turn: ${lost}.`;
  const engine = engineOverride ?? session.engine;
  if (!scopedEngineAllowed(engine)) return `A session scoped to department "${department}" runs only on ${SCOPED_ENGINES_PHRASE}, not "${engine}".`;
  // On a remote host the stage directory is the host's copy, synced and checked by the
  // remote staging; the local one plays no part, so it is neither prepared nor required.
  return remote ? undefined : refuseLocalScopedTurn(department, engine === "claude" ? claudeBin : undefined);
}

/**
 * Why a local scoped session's Claude Code at `claudeBin` may not run, or null: the terminal
 * view's idle start asks this too, since it starts Claude in the stage directory without a turn.
 * A session on another engine starts no Claude Code, so it has none to refuse.
 */
export function localScopedClaudeRefusal(session: Session, claudeBin = "claude"): string | null {
  if (!(sessionScopeDepartment(session)) || session.engine !== "claude") return null;
  const problem = scopedClaudeProblem(resolveBin("claude", claudeBin));
  return problem ? `This department-scoped session cannot start Claude Code: ${problem}.` : null;
}

/**
 * A local scoped turn: the directory is in place, and for a Claude turn (`claudeBin` given) its Claude Code can skip the
 * instructions above the stage directory. An opencode turn has no such step: its server is given the directory's files by
 * path and loads nothing above it (engines/opencode-scoped.ts), which the engine checks as it starts.
 */
function refuseLocalScopedTurn(department: string, claudeBin: string | undefined): string | undefined {
  const claude = claudeBin === undefined ? undefined : scopedClaudeProblem(resolveBin("claude", claudeBin));
  if (claude) return `This department-scoped session cannot start a turn: ${claude}.`;
  try {
    prepareDepartmentStage(department);
  } catch (err) {
    return `This department-scoped session cannot start a turn: ${err instanceof Error ? err.message : String(err)}.`;
  }
  return undefined;
}
