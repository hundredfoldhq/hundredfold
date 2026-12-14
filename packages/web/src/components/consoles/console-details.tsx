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
 * - Starts in: the directory the shell is started in (the host's configured directory, else home). It does not
 *   follow the shell, and if the start directory is missing the shell stays in home; neither is reported.
 * - Started by: a terminal is opened by the operator alone (the terminal routes are operator-only), named when an
 *   auth proxy forwards who they are (`userId`).
 * - The linked session is `parentSessionId`, a link that opens or shows that chat's tab.
 */
function stringField(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

/** The chat a console is linked to (its parent session), with the title the sessions list gives it. */
function linkedChat(session: ConsoleSession | undefined, list: readonly Record<string, unknown>[]): { id: string; title: string } | null {
  const id = stringField(session?.parentSessionId)
  if (!id) return null
  return { id, title: stringField(list.find((entry) => entry.id === id)?.title) ?? "Linked chat" }
}

function startedBy(session: ConsoleSession): string {
  const when = startedAt(session.createdAt)
  const who = stringField(session.userId) ?? "You"
  return when ? `${who} · ${when}` : who
}

/** The console's session, its host and its linked chat, from the queries the workspace already holds. */
function useConsoleRecord(sessionId: string) {
  const { data: sessions } = useSessions()
  const { data: hostList } = useTerminalHosts()
  const list = (sessions ?? []) as Record<string, unknown>[]
  const session = list.find((entry) => entry.id === sessionId) as ConsoleSession | undefined
  const host = session ? consoleHost(session, hostList?.hosts ?? EMPTY_HOSTS) : undefined
  return { session, host, linked: linkedChat(session, list) }
}

function LinkedChat({ chat }: { chat: { id: string; title: string } }) {
  const open = useOpenSession()
  return (
    <Field term="Linked session">
      <button
        type="button"
        onClick={() => open(chat.id)}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] px-2.5 py-0.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)]"
      >
        <MessageSquare aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{chat.title}</span>
      </button>
    </Field>
  )
}

function ShellFields({ host }: { host: TerminalHostWire | undefined }) {
  const cwd = consoleStartDir(host)
  const command = consoleCommand(host)
  return (
    <>
      {cwd ? (
        <Field term="Starts in">
          <Folder aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate font-[family-name:var(--font-code)] text-[var(--text-primary)]">{cwd}</span>
        </Field>
      ) : null}
      {command ? (
        <Field term="Command" className="max-w-full">
          <code className="truncate rounded bg-[var(--fill-tertiary)] px-2 py-0.5 font-[family-name:var(--font-code)] text-[var(--text-primary)]">{command}</code>
        </Field>
      ) : null}
    </>
  )
}

export function ConsoleDetails({ sessionId, className }: { sessionId: string; className?: string }) {
  const { session, host, linked } = useConsoleRecord(sessionId)
  const live = useConsoleLive(sessionId)
  return (
    // The group names the details; the list inside keeps its own semantics (a role on the <dl> would orphan its terms).
    <div role="group" aria-label="Console details" data-console-details className={cn("shrink-0", className)}>
      <dl className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pb-2 pt-3 text-[length:var(--text-caption1)]">
        {live ? (
          // A list holds only terms and their values: the state is one, its term for assistive tech alone.
          <div className="flex items-center">
            <dt className="sr-only">State</dt>
            <dd className="m-0"><ConsoleStatus live={live} /></dd>
          </div>
        ) : null}
        <ShellFields host={host} />
        {session ? <Field term="Host">{host?.label ?? (session.sourceRef || "Unknown host")}</Field> : null}
        {session ? <Field term="Started by">{startedBy(session)}</Field> : null}
        {linked ? <LinkedChat chat={linked} /> : null}
      </dl>
    </div>
  )
}
