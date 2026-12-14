import type { TickEntry, TickRecord } from "@/lib/api-auto-dispatch"

/**
 * What one board-walk tick decided about each Todo, sorted into the groups the
 * page shows: started, stuck, unclear, refused, gated, ready. Pure, so the
 * grouping is tested apart from the page.
 *
 * A tick entry's `kind` is the gateway's account of the decision after it was
 * applied (`board-walk/apply.ts`): a start that went ahead keeps `dispatch`, a
 * refused one becomes `refused`, and a Todo left alone carries the model's
 * verdict (`ready`, `gated`, `stuck`, `unclear`). Entries with no Todo (the
 * tick's own notes: "nothing to do", a hold, an error) are not decisions and
 * the summary sentence already says them.
 */

export type DecisionGroup = "started" | "stuck" | "unclear" | "refused" | "gated" | "ready" | "undecided" | "other"

/** Display order: what the walk did, then what needs a person, then the rest. */
export const DECISION_GROUPS: readonly DecisionGroup[] = ["started", "stuck", "unclear", "refused", "gated", "ready", "undecided", "other"]

export const GROUP_LABEL: Record<DecisionGroup, string> = {
  started: "Started",
  stuck: "Stuck",
  unclear: "Unclear",
  refused: "Refused",
  gated: "Gated",
  ready: "Ready",
  undecided: "Not decided",
  other: "Other",
}

/** The groups that need a person to act: the walk cannot move them itself.
 *  `undecided` is not one: it is a Todo the walk never got to (a failed or cut-short
 *  turn records one for every open Todo), which says nothing about the Todo. */
export const NEEDS_A_PERSON: ReadonlySet<DecisionGroup> = new Set(["stuck", "unclear"])

export interface Decision extends TickEntry {
  workItemId: string
  group: DecisionGroup
}

const GROUP_OF_KIND: Partial<Record<string, DecisionGroup>> = {
  stuck: "stuck",
  unclear: "unclear",
  undecided: "undecided",
  refused: "refused",
  gated: "gated",
  park: "gated",
  hold: "gated",
  ready: "ready",
  release: "ready",
}

export function groupOf(entry: TickEntry): DecisionGroup {
  // A start the gateway carried out; anything it did not carry out is `refused`.
  if (entry.kind === "dispatch") return entry.outcome?.startsWith("started") ? "started" : "other"
  return GROUP_OF_KIND[entry.kind] ?? "other"
}

/** The tick's per-Todo decisions, in display-group order (stable within a group). */
export function decisionsOf(tick: TickRecord): Decision[] {
  const decisions = tick.entries
    .filter((entry): entry is TickEntry & { workItemId: string } => !!entry.workItemId)
    .map((entry) => ({ ...entry, group: groupOf(entry) }))
  const rank = (group: DecisionGroup) => DECISION_GROUPS.indexOf(group)
  return decisions
    .map((decision, index) => ({ decision, index }))
    .sort((a, b) => rank(a.decision.group) - rank(b.decision.group) || a.index - b.index)
    .map(({ decision }) => decision)
}

export type GroupCounts = Partial<Record<DecisionGroup, number>>

export function countGroups(decisions: readonly Decision[]): GroupCounts {
  const counts: GroupCounts = {}
  for (const decision of decisions) counts[decision.group] = (counts[decision.group] ?? 0) + 1
  return counts
}

/** The Todos a tick started, and the ones it left for a person, by id (first mention wins). */
export function tickHeadline(tick: TickRecord | undefined): { started: Decision[]; needsPerson: Decision[] } {
  if (!tick) return { started: [], needsPerson: [] }
  const decisions = decisionsOf(tick)
  const unique = (list: Decision[]) => list.filter((decision, index) => list.findIndex((other) => other.workItemId === decision.workItemId) === index)
  return {
    started: unique(decisions.filter((decision) => decision.group === "started")),
    needsPerson: unique(decisions.filter((decision) => NEEDS_A_PERSON.has(decision.group))),
  }
}

/** The newest tick that actually walked the board, which is what the overview's
 *  "Started" and "Needs a person" describe: one that ran to the end, or one that
 *  decided something before it stopped. A skipped tick (busy) or a turn that
 *  failed before deciding anything says nothing about the board. */
export function lastWalkedTick(ticks: readonly TickRecord[]): TickRecord | undefined {
  return ticks.find((tick) => tick.outcome === "ok" || tick.entries.some((entry) => entry.workItemId && entry.kind !== "undecided"))
}

/** The tick outcome as the run glyph reads it. */
export function tickGlyph(outcome: TickRecord["outcome"]): "ok" | "error" | "none" {
  if (outcome === "ok") return "ok"
  if (outcome === "failed" || outcome === "invalid-rules") return "error"
  return "none"
}

export const OUTCOME_LABEL: Record<TickRecord["outcome"], string> = {
  ok: "Ran",
  failed: "Failed",
  "invalid-rules": "Rules not valid",
  busy: "Skipped: the previous tick was still running",
  disabled: "Switched off",
}
