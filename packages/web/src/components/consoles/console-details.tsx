import type { ReactNode } from "react"
import { Folder, MessageSquare } from "@/components/ui/icon"
import { useOpenSession } from "@/components/chat/file-open-context"
import { useSessions } from "@/hooks/use-sessions"
import type { TerminalHostWire } from "@/lib/api-terminals"
import { cn } from "@/lib/utils"
import { useTerminalHosts } from "./console-hosts"
import { consoleCommand, consoleHost, consoleStartDir, type ConsoleSession } from "./console-info"
import { useConsoleLive } from "./console-live"
import { ConsoleStatus } from "./consoles-sidebar"

const EMPTY_HOSTS: TerminalHostWire[] = []

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })
const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

function startedAt(value: string | null | undefined): string | null {
  const time = Date.parse(value ?? "")
  if (!Number.isFinite(time)) return null
  const date = new Date(time)
  return (date.toDateString() === new Date().toDateString() ? TIME : DAY).format(date)
}

function Field({ term, children, className }: { term: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <dt className="shrink-0 text-[var(--text-tertiary)]">{term}</dt>
      <dd className="m-0 flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">{children}</dd>
    </div>
  )
}

/**
 * A console's details, above its terminal (the mock-up's console screen): its state, where the shell started, the
 * command that started it, who started it, its host and the chat it is linked to. Everything comes from the session
 * record and `GET /api/terminals/hosts`; a field neither carries is left out rather than guessed.
 *
 * - The working directory is where the shell started (the host's configured directory, else home); the shell's
 *   live directory is not reported.
 * - Started by: a terminal is opened by the operator alone (the terminal routes are operator-only), named when an
 *   auth proxy forwards who they are (`userId`).
 * - The linked session is `parentSessionId`, a link that opens or shows that chat's tab.
 */
export function ConsoleDetails({ sessionId, className }: { sessionId: string; className?: string }) {
  const { data: sessions } = useSessions()
  const { data: hostList } = useTerminalHosts()
  const open = useOpenSession()
  const live = useConsoleLive(sessionId)
  const list = (sessions ?? []) as Record<string, unknown>[]
  const session = list.find((entry) => entry.id === sessionId) as ConsoleSession | undefined
  const host = session ? consoleHost(session, hostList?.hosts ?? EMPTY_HOSTS) : undefined
  const command = consoleCommand(host)
  const cwd = consoleStartDir(host)
  const when = startedAt(session?.createdAt)
  const linkedId = typeof session?.parentSessionId === "string" && session.parentSessionId ? session.parentSessionId : null
  const linked = linkedId ? list.find((entry) => entry.id === linkedId) : undefined
  const linkedTitle = (typeof linked?.title === "string" && linked.title.trim()) || "Linked chat"
  const starter = typeof session?.userId === "string" && session.userId ? session.userId : "You"
  return (
    <dl
      role="group"
      aria-label="Console details"
      data-console-details
      className={cn("m-0 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pb-2 pt-3 text-caption1", className)}
    >
      {live ? <ConsoleStatus live={live} className="text-caption1" /> : null}
      {cwd ? (
        <Field term="Working directory">
          <Folder aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate font-[family-name:var(--font-code)] text-[var(--text-primary)]">{cwd}</span>
        </Field>
      ) : null}
      {command ? (
        <Field term="Command" className="max-w-full">
          <code className="truncate rounded-md bg-[var(--fill-tertiary)] px-2 py-0.5 font-[family-name:var(--font-code)] text-[var(--text-primary)]">{command}</code>
        </Field>
      ) : null}
      {session ? <Field term="Host">{host?.label ?? (session.sourceRef || "Unknown host")}</Field> : null}
      {session ? <Field term="Started by">{when ? `${starter} · ${when}` : starter}</Field> : null}
      {linkedId ? (
        <Field term="Linked session">
          <button
            type="button"
            onClick={() => open(linkedId)}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] px-2.5 py-0.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)]"
          >
            <MessageSquare aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{linkedTitle}</span>
          </button>
        </Field>
      ) : null}
    </dl>
  )
}
