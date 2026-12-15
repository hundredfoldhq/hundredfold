/* How a session row is told apart from its neighbours: whose avatar and name it carries, whether the operator
 * started it, and the loudest thing a folded parent is hiding. Shared by the sidebar's Tree view and the
 * context inspector's Sessions tab, so the two read a session the same way. */

import type { Employee } from "@/lib/api"
import { TERMINAL_AVATAR } from "@/components/ui/employee-avatar"
import { isTerminalSession } from "@/lib/terminal-session"
import { isFocusedSession } from "@/components/chat/chat-route-helpers"
import { getStatusDot, type Session } from "@/components/chat/session-signals"
import type { HiddenTreeSignal } from "@/components/chat/session-tree-row"

/** The loudest signal among the sessions a folded parent hides, in the order
 *  the row dot itself ranks them: a fresh error, then live work (running,
 *  stalled or background), then unread. */
export function hiddenTreeSignal(hidden: readonly Session[], readSessions: Set<string>, now = Date.now()): HiddenTreeSignal {
  let signal: HiddenTreeSignal = null
  for (const session of hidden) {
    const dot = getStatusDot(session, readSessions, false, now)
    if (!dot) continue
    if (dot.label === "error") return "error"
    if (dot.label !== "unread") signal = "running"
    else if (!signal) signal = "unread"
  }
  return signal
}

// Session keys the gateway gives sessions it starts on its own: a Todo
// dispatch, a capture being shaped, a delegation. These are recorded with
// source "web" like a typed chat, so the source alone cannot tell them apart.
const DISPATCHED_SOURCE_REF = /^(todo-dispatcher|todo-shaper|delegation):/

/** A top-level session the operator did not start by typing into it: a system
 *  employee's run, a gateway-dispatched session, or any source the Focused
 *  filter already treats as automated. Tree view only; Focused is unchanged. */
export function isDispatchedRoot(
  s: Pick<Session, "source" | "sourceRef" | "employee" | "parentSessionId">,
  employeeData: Map<string, Employee>,
): boolean {
  if (!isFocusedSession(s)) return true
  if (s.employee && employeeData.get(s.employee)?.system) return true
  return DISPATCHED_SOURCE_REF.test(String(s.sourceRef ?? ""))
}

export function titleCase(slug: string | null | undefined): string {
  if (!slug) return ""
  return slug.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")
}

/** Resolve the avatar slug + human label for a flat session row. Direct/COO
 *  sessions borrow the portal identity; cron/employee-less sessions fall back to
 *  it too — they have no org employee, so search (which flattens cron rows that
 *  the grouped view renders separately) must not `.split()` a null employee.
 *  The rest use their employee's org profile. */
export function resolveRowIdentity(
  s: Pick<Session, "source" | "sourceRef" | "employee"> & { engine?: unknown },
  opts: { portalSlug: string; portalName: string; employeeData: Map<string, Employee> },
): { avatarName: string; displayName: string } {
  const { portalSlug, portalName, employeeData } = opts
  if (isTerminalSession(s)) return { avatarName: TERMINAL_AVATAR, displayName: "Terminal" }
  if (isDirectSession(s, portalSlug) || !s.employee) {
    return { avatarName: portalSlug, displayName: portalName }
  }
  const emp = s.employee
  return { avatarName: emp, displayName: employeeData.get(emp)?.displayName || titleCase(emp) }
}

export function isCronSession(session: Pick<Session, "source" | "sourceRef">): boolean {
  return session.source === "cron" || (session.sourceRef || "").startsWith("cron:")
}

export function isDirectSession(
  session: Pick<Session, "source" | "sourceRef" | "employee">,
  portalSlug?: string,
): boolean {
  if (isCronSession(session)) return false
  if (!session.employee) return true
  // A session tagged with the portal slug is a direct/COO session, not a
  // pseudo-employee — fold it into the direct group rather than a phantom one
  // that renders with the portal's own title.
  return !!portalSlug && session.employee.toLowerCase() === portalSlug
}
