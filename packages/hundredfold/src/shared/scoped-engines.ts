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
 * Whether a department-scoped session can actually run on `engine` with this configuration: an allowed engine, and for
 * opencode the server mode its read-back needs (a plain `run` is never given to a scoped session). Every gate that decides
 * where a session may be put or sent (a new session, a switch, a Todo's override, the fallback chain) asks this, so none
 * of them accepts an engine whose every turn the engine would refuse. The turn gate and org load ask {@link scopedEngineAllowed}
 * only: the mode is the operator's to change at any time, and the engine states it when a turn meets it.
 */
export function scopedEngineUsable(engine: string | null | undefined, config: ScopedEngineConfig): boolean {
  return scopedEngineAllowed(engine) && (engine !== "opencode" || config.engines.opencode?.mode === "server");
}

/** Why an allowed scoped engine is not usable now, or undefined: the sentence the refusals add. */
export function scopedEngineUnusableReason(engine: string | null | undefined, config: ScopedEngineConfig): string | undefined {
  return scopedEngineAllowed(engine) && !scopedEngineUsable(engine, config) ? SCOPED_OPENCODE_MODE_PROBLEM : undefined;
}
