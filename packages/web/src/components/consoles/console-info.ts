import type { TerminalHostWire } from "@/lib/api-terminals"
import { isTerminalSession } from "@/lib/terminal-session"

/**
 * What the Consoles sidebar and a console's details read off a terminal session and its host, using only what
 * the session record and `GET /api/terminals/hosts` already carry. A terminal session keeps its host's id in
 * `sourceRef` (gateway terminals/session.ts) and the host's label as its first title.
 */

export interface ConsoleSession {
  id: string
  title?: string | null
  engine?: unknown
  source?: unknown
  sourceRef?: string | null
  createdAt?: string | null
  lastActivity?: string | null
  parentSessionId?: string | null
  userId?: string | null
}

/** The Pinned section's key: no host id can be it (configured ids admit no ":", derived ones start "ssh:"). */
export const PINNED_CONSOLES = ":pinned"

export interface ConsoleSection {
  /** The host's id; an id the gateway no longer lists keeps its own section, named by the id. `PINNED_CONSOLES`
   *  for the Pinned section. */
  hostId: string
  label: string
  detail?: string
  consoles: ConsoleSession[]
}

/** The terminal sessions in a sessions list (as `useSessions` or the session search returns it). */
export function terminalSessions(list: readonly Record<string, unknown>[] | undefined): ConsoleSession[] {
  return (list ?? []).filter((session): session is Record<string, unknown> & ConsoleSession =>
    typeof session.id === "string" && isTerminalSession(session))
}

export function consoleTitle(session: ConsoleSession): string {
  return (typeof session.title === "string" && session.title.trim()) || "Console"
}

export function consoleHost(session: ConsoleSession, hosts: readonly TerminalHostWire[]): TerminalHostWire | undefined {
  return session.sourceRef ? hosts.find((host) => host.id === session.sourceRef) : undefined
}

/** How the shell was started, as the gateway starts it (terminals/shell-engine.ts `terminalCommand`): a login
 *  shell on the gateway, or ssh to the host. The gateway's shell setting is not on any route, so it is not named. */
export function consoleCommand(host: TerminalHostWire | undefined): string | null {
  if (!host) return null
  if (host.kind === "ssh" && host.destination) return `ssh ${host.destination}`
  return host.kind === "local" ? "Login shell" : null
}

/** Where the shell started: the host's configured directory, else the login's home. The shell may have moved
 *  since; its live directory is not reported. */
export function consoleStartDir(host: TerminalHostWire | undefined): string | null {
  if (!host) return null
  return host.cwd || "~"
}

function activity(session: ConsoleSession): number {
  const value = Date.parse(session.lastActivity ?? session.createdAt ?? "")
  return Number.isFinite(value) ? value : 0
}

/** Whether a console matches a search: its title, or its host's label, address or id. */
export function matchesConsoleSearch(session: ConsoleSession, host: TerminalHostWire | undefined, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [consoleTitle(session), host?.label, host?.detail, host?.destination, session.sourceRef]
    .some((text) => typeof text === "string" && text.toLowerCase().includes(q))
}

/** Terminal sessions split into the pinned ones and the rest by host id. */
function groupConsoles(sessions: readonly ConsoleSession[], pins: ReadonlySet<string>) {
  const byHost = new Map<string, ConsoleSession[]>()
  const pinned: ConsoleSession[] = []
  for (const session of sessions.filter((entry) => isTerminalSession(entry))) {
    if (pins.has(session.id)) {
      pinned.push(session)
      continue
    }
    const hostId = session.sourceRef || ""
    byHost.set(hostId, [...(byHost.get(hostId) ?? []), session])
  }
  return { pinned, byHost }
}

/** The consoles: the pinned ones first in a Pinned section, then one section per host in the gateway's host order
 *  (hosts it no longer lists last), each section most recent first. Sessions that are not terminals are left out. */
export function consoleSections(
  sessions: readonly ConsoleSession[],
  hosts: readonly TerminalHostWire[],
  pins: ReadonlySet<string> = new Set(),
): ConsoleSection[] {
  const { pinned, byHost } = groupConsoles(sessions, pins)
  const sections: ConsoleSection[] = pinned.length ? [{ hostId: PINNED_CONSOLES, label: "Pinned", consoles: pinned }] : []
  for (const host of hosts) {
    const consoles = byHost.get(host.id)
    if (!consoles) continue
    byHost.delete(host.id)
    sections.push({ hostId: host.id, label: host.label, detail: host.detail, consoles })
  }
  for (const [hostId, consoles] of byHost) sections.push({ hostId, label: hostId || "Unknown host", consoles })
  for (const section of sections) section.consoles.sort((a, b) => activity(b) - activity(a))
  return sections
}
