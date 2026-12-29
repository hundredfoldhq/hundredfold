/**
 * What a confined Claude turn's `--settings` file carries. A module of its own, with no imports, so that the
 * settings builder can use it without pulling in the engines the confinement flags (confinement-flags.ts) name.
 */

/**
 * Denied to a confined turn, which attaches no files and reaches nothing of its own. A deny rule also wins over any
 * allow rule the operator's own settings carry.
 */
export const CLAUDE_CONFINED_DENY = ["Read", "Edit", "Write", "Bash", "Glob", "Grep", "WebFetch", "WebSearch"] as const;

/** The `permissions` a confined Claude session's `--settings` file carries, for every kind of session that is confined. */
export function confinedClaudePermissions(): { deny: string[] } {
  return { deny: [...CLAUDE_CONFINED_DENY] };
}
