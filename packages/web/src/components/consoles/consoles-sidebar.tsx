import { useContext, useDeferredValue, useMemo, useState } from "react"
import { Search, SquareTerminal } from "@/components/ui/icon"
import { useOpenSession } from "@/components/chat/file-open-context"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { usePinnedSessions, useSessionSearch, useSessions } from "@/hooks/use-sessions"
import { usePins } from "@/hooks/use-pins"
import { chatSessionDragProps } from "@/routes/chat/chat-session-dnd"
import type { TerminalHostWire } from "@/lib/api-terminals"
import { cn } from "@/lib/utils"
import { NewConsoleMenu, useTerminalHosts } from "./console-hosts"
import { consoleCommand, consoleHost, consoleSections, consoleTitle, matchesConsoleSearch, terminalSessions, type ConsoleSection, type ConsoleSession } from "./console-info"
import { consoleLiveLabel, useConsoleLiveMap, type ConsoleLive } from "./console-live"

const EMPTY_HOSTS: TerminalHostWire[] = []

/** A console's state in words, with a dot that only repeats them. Nothing when nothing is known. */
export function ConsoleStatus({ live, className }: { live: ConsoleLive | undefined; className?: string }) {
  const label = consoleLiveLabel(live)
  if (!label || !live) return null
  const tone = live.state === "running"
    ? "text-[var(--system-green)]"
    : live.state === "exited" && live.code !== 0 ? "text-[var(--system-red)]" : "text-[var(--text-tertiary)]"
  return (
    <span data-console-status={live.state} className={cn("inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--text-caption2)] font-[var(--weight-medium)]", tone, className)}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  )
}

function ConsoleRow({ session, host, live, current, onOpen }: {
  session: ConsoleSession
  host: TerminalHostWire | undefined
  live: ConsoleLive | undefined
  current: boolean
  onOpen: (sessionId: string) => void
}) {
  const command = consoleCommand(host)
  return (
    <button
      type="button"
      data-console-row={session.id}
      aria-current={current ? "true" : undefined}
      onClick={() => onOpen(session.id)}
      // A console drags into the panes like a chat row: it is a session.
      draggable
      {...chatSessionDragProps(session.id)}
      className={cn(
        "flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
        current ? "bg-[var(--fill-secondary)]" : "hover:bg-[var(--fill-tertiary)]",
      )}
    >
      <span aria-hidden className={cn(
        "grid size-7 shrink-0 place-items-center rounded-md bg-[var(--fill-tertiary)]",
        live?.state === "running" ? "text-[var(--accent)]" : "text-[var(--text-secondary)]",
      )}>
        <SquareTerminal className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]", current && "font-[var(--weight-semibold)]")}>{consoleTitle(session)}</span>
        {command ? <span className="truncate font-[family-name:var(--font-code)] text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">{command}</span> : null}
      </span>
      <ConsoleStatus live={live} className="shrink-0" />
    </button>
  )
}

const NO_PINS: ReadonlySet<string> = new Set()

/** The loaded consoles, with any pinned one the sessions page has not loaded, as the chat list adds its pins. */
function useLoadedConsoles(): { loaded: ConsoleSession[]; pins: ReadonlySet<string> } {
  const { data: sessions } = useSessions()
  const { data: pinnedRows } = usePinnedSessions()
  const { data: pins = NO_PINS } = usePins()
  const loaded = useMemo(() => {
    const list = terminalSessions(sessions)
    const ids = new Set(list.map((session) => session.id))
    for (const session of terminalSessions(pinnedRows as Record<string, unknown>[] | undefined)) {
      if (!ids.has(session.id)) list.push(session)
    }
    return list
  }, [pinnedRows, sessions])
  return { loaded, pins }
}

/** The consoles to list, pinned first and then by host: every loaded one, or, while searching, those that match
 *  plus the ones the gateway's session search finds beyond the loaded page (it holds a bounded window of each group). */
function useConsoleList(query: string) {
  const { loaded, pins } = useLoadedConsoles()
  const { data: hostList } = useTerminalHosts()
  const hosts = hostList?.enabled ? hostList.hosts : EMPTY_HOSTS
  const searching = query.trim().length > 0
  const { data: searchResults } = useSessionSearch(query)
  const sections = useMemo(() => {
    if (!searching) return consoleSections(loaded, hosts, pins)
    const seen = new Set(loaded.map((session) => session.id))
    const found = terminalSessions(searchResults).filter((session) => !seen.has(session.id))
    const matching = [...loaded, ...found].filter((session) =>
      found.includes(session) || matchesConsoleSearch(session, consoleHost(session, hosts), query))
    return consoleSections(matching, hosts, pins)
  }, [query, hosts, loaded, pins, searchResults, searching])
  const emptyText = searching
    ? "No consoles match."
    : hostList && !hostList.enabled
      ? hostList.disabledReason ?? "Consoles are off."
      : "No consoles yet. New console opens a shell on one of the hosts."
  return { sections, hosts, emptyText }
}

function ConsoleSearch({ value, onChange, phone }: { value: string; onChange: (value: string) => void; phone: boolean }) {
  return (
    <label className={cn("mx-3 mb-2 flex items-center", phone ? "h-11" : "h-9", " gap-2 rounded-lg bg-[var(--fill-tertiary)] px-2.5 text-[var(--text-tertiary)] focus-within:outline focus-within:outline-2 focus-within:outline-[var(--accent)]")}>
      <Search aria-hidden className="size-3.5 shrink-0" />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Search consoles"
        placeholder="Search consoles"
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
      />
    </label>
  )
}

function HostSection({ section, hosts, focusedTabId, onOpen }: {
  section: ConsoleSection
  hosts: readonly TerminalHostWire[]
  focusedTabId: string | null
  onOpen: (sessionId: string) => void
}) {
  const live = useConsoleLiveMap()
  return (
    <section aria-label={section.label} data-console-host={section.hostId} className="pb-2">
      <h3 className="flex items-center gap-2 px-2 pb-1 pt-2 text-[length:var(--text-caption2)] font-[var(--weight-medium)] text-[var(--text-tertiary)]">
        <span className="truncate">{section.label}</span>
        <span className="ml-auto tabular-nums text-[var(--text-quaternary)]">{section.consoles.length}</span>
      </h3>
      {section.consoles.map((session) => (
        <ConsoleRow
          key={session.id}
          session={session}
          host={consoleHost(session, hosts)}
          live={live.get(session.id)}
          current={focusedTabId === session.id}
          onOpen={onOpen}
        />
      ))}
    </section>
  )
}

/**
 * The Consoles section's sidebar (plan D10, D15): the terminal sessions, one section per host, each row with what
 * its shell is doing; New console (the host menu); and a search. Picking a console opens its tab, or shows it
 * where it is already open, through the workspace's session opener: a console tab is a session tab, bare id and
 * all. It changes nothing else: no tab is opened, closed or moved by showing this list. On the phone (`phone`) it is
 * the list view More's Consoles opens (use-phone-consoles.ts): full width, under the safe area, with 44px targets.
 */
export function ConsolesSidebar({ onOpenBeside, phone = false }: { onOpenBeside?: (sessionId: string) => void; phone?: boolean }) {
  const open = useOpenSession()
  const focusedTabId = useContext(TabHostContext)?.focusedTabId ?? null
  const [query, setQuery] = useState("")
  const { sections, hosts, emptyText } = useConsoleList(useDeferredValue(query))
  return (
    <aside aria-label="Consoles" data-consoles-sidebar className={cn("flex h-full min-w-0 flex-col", phone && "bg-[var(--sidebar-bg)]")}>
      <div className={cn("flex flex-wrap items-center gap-2 px-4 pb-2", phone ? "pt-[max(var(--safe-top),8px)]" : "pt-3")}>
        <h2 className={cn("flex-1 font-[var(--weight-semibold)] text-[var(--text-primary)]", phone ? "text-[length:var(--text-title2)]" : "text-[length:var(--text-headline)]")}>Consoles</h2>
        <NewConsoleMenu hosts={hosts} onOpen={open} onOpenBeside={onOpenBeside} className={phone ? "h-11 px-3" : undefined} />
      </div>
      <ConsoleSearch value={query} onChange={setQuery} phone={phone} />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sections.map((section) => (
          <HostSection key={section.hostId} section={section} hosts={hosts} focusedTabId={focusedTabId} onOpen={open} />
        ))}
        {sections.length === 0 ? <p className="px-2 pt-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">{emptyText}</p> : null}
      </div>
    </aside>
  )
}
