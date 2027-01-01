import type { WorkItemCompactWire } from "@/lib/api"
import { isParked } from "@/lib/parked"
import { formatCountdown } from "./util"

/** Which of the inbox's kickers an entry belongs to. */
export type AttentionKind = "blocked" | "recovering" | "manager" | "deadline" | "held"

export const ATTENTION_GROUPS: { kind: AttentionKind; label: string }[] = [
  { kind: "recovering", label: "Recovering automatically" },
  { kind: "manager", label: "Manager attention" },
  { kind: "held", label: "Waiting for your choice" },
  { kind: "blocked", label: "Blocked" },
  { kind: "deadline", label: "Deadline at risk" },
]

/** What a card says the Todo is doing, and its line when nothing better is known. */
export const ATTENTION_COPY: Record<AttentionKind, { verb: string; fallback: string }> = {
  blocked: { verb: "is blocked", fallback: "Blocked and waiting on a decision or missing input." },
  recovering: { verb: "is recovering", fallback: "Recovering automatically." },
  manager: { verb: "needs a manager", fallback: "Needs a manager to look at it." },
  deadline: { verb: "has a deadline at risk", fallback: "Its deadline is at risk. Open it for why and the quick fixes." },
  held: { verb: "is waiting for your choice", fallback: "What it comes after was cancelled. Open it to choose what happens." },
}

export function attentionKind(item: WorkItemCompactWire): AttentionKind {
  if (item.attentionLane === "recovering") return "recovering"
  if (item.attentionLane === "manager") return "manager"
  if (item.attentionLane === "held") return "held"
  // A blocked Todo keeps its way out, whatever its deadline is doing.
  if (item.attentionLane === "deadline" && item.status !== "blocked") return "deadline"
  return "blocked"
}

/** A stopped Todo's own account of the wait, for the inbox line that
 *  otherwise says "Blocked and waiting on a decision or missing input." to a
 *  Todo that is waiting on a quota window and not on anybody. Null when the stop
 *  carries neither, and the caller's fallback copy still applies. */
export function stopCauseQuote(item: WorkItemCompactWire, now = Date.now()): string | null {
  if (item.unblockHint) return `${item.unblockHint.what} — ${item.unblockHint.who}`
  if (!isParked(item.parkedUntil, now)) return null
  return `Waiting on a clock, not on you — back in ${formatCountdown(item.parkedUntil!, now)}.`
}
