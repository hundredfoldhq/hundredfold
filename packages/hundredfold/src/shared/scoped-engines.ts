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
