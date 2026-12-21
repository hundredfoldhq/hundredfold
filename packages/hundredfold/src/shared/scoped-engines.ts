import { gatewayPlatform } from "./gateway-platform.js";

/**
 * The engines a department-scoped session may run on: claude, whose layout the department's
 * stage directory is written in, and opencode, which is handed that same directory's
 * instructions and skills by path (engines/opencode-scoped.ts). One list feeds every gate (org
 * load, a new session, an engine switch, the turn gate, the fallback chain) so they cannot disagree.
 */
export const SCOPED_ENGINES = ["claude", "opencode"] as const;

/** Whether a department-scoped session may run on `engine`. */
export function scopedEngineAllowed(engine: string | null | undefined): boolean {
  return (SCOPED_ENGINES as readonly string[]).includes(engine ?? "");
}

/** The allowed engines as the refusals name them: "the claude or opencode engine". */
export const SCOPED_ENGINES_PHRASE = `the ${SCOPED_ENGINES.join(" or ")} engine`;

/** The mode a department-scoped opencode session needs, named as the refusal says it. */
export const SCOPED_OPENCODE_MODE_PROBLEM = "a department-scoped opencode session needs `engines.opencode.mode: server`, whose server can be read back before it is used; `run` mode cannot be";

/** The slice of the configuration these gates read. */
export interface ScopedEngineConfig {
  engines: { opencode?: { mode?: unknown } };
}

/**
 * Why a Windows gateway runs no department-scoped opencode session of its own: the session's private folders are held
 * to POSIX mode bits, which Windows does not have. macOS has them and is allowed, though the confinement has only been
 * verified against OpenCode's loader on Linux. A session on an agent's `remoteHost` is not the gateway's, so it is not
 * refused for this.
 */
export const SCOPED_OPENCODE_PLATFORM_PROBLEM = "a department-scoped opencode session cannot run on a Windows gateway, which lacks the POSIX file modes that keep the session's private folders private (an agent with a `remoteHost` runs it on that host, and claude runs on the gateway)";

/** Where the session would run: on a remote host, else on this gateway, whose platform is `platform` (default: {@link gatewayPlatform}). */
export interface ScopedEngineWhere {
  remote?: boolean;
  platform?: NodeJS.Platform;
}

/** Why this gateway's platform rules out a department-scoped opencode session that would run on it, or undefined. */
export function scopedOpencodePlatformProblem(where: ScopedEngineWhere = {}): string | undefined {
  return !where.remote && (where.platform ?? gatewayPlatform()) === "win32" ? SCOPED_OPENCODE_PLATFORM_PROBLEM : undefined;
}

/**
 * Whether a department-scoped session can actually run on `engine` with this configuration: an allowed engine, and for
 * opencode a gateway it may run on (or a remote host) and the server mode its read-back needs (a plain `run` is never
 * given to a scoped session). Every gate that decides where a session may be put or sent (a new session, a switch, a
 * Todo's override, the fallback chain) asks this, so none of them accepts an engine whose every turn the engine would
 * refuse. The turn gate and org load ask {@link scopedEngineAllowed} only: the mode is the operator's to change at any
 * time, and the engine states it, as it does the platform, when a turn meets it.
 */
export function scopedEngineUsable(engine: string | null | undefined, config: ScopedEngineConfig, where: ScopedEngineWhere = {}): boolean {
  return scopedEngineAllowed(engine) && scopedEngineUnusableReason(engine, config, where) === undefined;
}

/** Why an allowed scoped engine is not usable now, or undefined: the sentence the refusals add. The platform comes first, since no mode would help it. */
export function scopedEngineUnusableReason(engine: string | null | undefined, config: ScopedEngineConfig, where: ScopedEngineWhere = {}): string | undefined {
  if (engine !== "opencode") return undefined;
  return scopedOpencodePlatformProblem(where) ?? (config.engines.opencode?.mode === "server" ? undefined : SCOPED_OPENCODE_MODE_PROBLEM);
}

/** What a refusal adds after "so it cannot … on opencode": only the mode is something the operator can change. */
export function scopedUnusableWhile(reason: string): string {
  return reason === SCOPED_OPENCODE_MODE_PROBLEM ? " while `engines.opencode.mode` is not `server`" : "";
}
