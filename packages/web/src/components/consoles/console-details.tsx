import { Folder, MessageSquare } from "@/components/ui/icon"
import { useOpenSession } from "@/components/chat/file-open-context"
import { useSessions } from "@/hooks/use-sessions"
import type { TerminalHostWire } from "@/lib/api-terminals"
import { InspectorRow, InspectorStackedRow } from "@/components/chat/inspector/inspector-frame"
import { useTerminalHosts } from "./console-hosts"
import { consoleCommand, consoleHost, consoleStartDir, type ConsoleSession } from "./console-info"
import { useConsoleLive, type ConsoleLive } from "./console-live"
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

/**
 * A console's details, in its context inspector (the right-hand sidebar a chat's context sits in, or the phone's
 * sheet): its state, where the shell started, the command that started it, who started it, its host and the chat
 * it is linked to. Everything comes from the session record and `GET /api/terminals/hosts`; a field neither carries
 * is left out rather than guessed.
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
    <InspectorStackedRow label="Linked session">
      <button
        type="button"
        onClick={() => open(chat.id)}
        className="-mx-2 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-md)] px-2 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)] md:min-h-8 [&_svg]:size-4 [&_svg]:shrink-0"
      >
        <MessageSquare aria-hidden className="text-[var(--text-tertiary)]" />
        <span className="min-w-0 truncate">{chat.title}</span>
      </button>
    </InspectorStackedRow>
  )
}

function ShellFields({ host }: { host: TerminalHostWire | undefined }) {
  const cwd = consoleStartDir(host)
  const command = consoleCommand(host)
  return (
    <>
      {cwd ? (
        <InspectorStackedRow label="Starts in" className="items-center gap-1.5">
          <Folder aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
          <span className="min-w-0 break-all font-[family-name:var(--font-code)] text-[var(--text-primary)]">{cwd}</span>
        </InspectorStackedRow>
      ) : null}
      {command ? (
        <InspectorStackedRow label="Command">
          <code className="min-w-0 break-all rounded bg-[var(--fill-tertiary)] px-2 py-0.5 font-[family-name:var(--font-code)] text-[var(--text-primary)]">{command}</code>
        </InspectorStackedRow>
      ) : null}
    </>
  )
}

/** The console's state and the label its host is known by: what its phone context line names. */
export function useConsoleSummary(sessionId: string): { host: string | null; live: ConsoleLive | undefined } {
  const { session, host } = useConsoleRecord(sessionId)
  return { host: session ? hostLabel(session, host) : null, live: useConsoleLive(sessionId) }
}

function hostLabel(session: ConsoleSession, host: TerminalHostWire | undefined): string {
  return host?.label ?? (session.sourceRef || "Unknown host")
}

/** The details as a list of terms and values, one per row, for the inspector's Console section. */
export function ConsoleDetails({ sessionId }: { sessionId: string }) {
  const { session, host, linked } = useConsoleRecord(sessionId)
  const live = useConsoleLive(sessionId)
  return (
    // The group names the details; the list inside keeps its own semantics (a role on the <dl> would orphan its terms).
    <div role="group" aria-label="Console details" data-console-details>
      <dl className="m-0 flex flex-col">
        {live ? <InspectorRow label="State"><ConsoleStatus live={live} className="text-[length:var(--text-footnote)]" /></InspectorRow> : null}
        {session ? <InspectorRow label="Host"><span className="truncate">{hostLabel(session, host)}</span></InspectorRow> : null}
        <ShellFields host={host} />
        {session ? <InspectorRow label="Started by"><span className="truncate">{startedBy(session)}</span></InspectorRow> : null}
        {linked ? <LinkedChat chat={linked} /> : null}
      </dl>
    </div>
  )
}
