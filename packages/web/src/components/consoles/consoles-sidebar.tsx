import { useContext, useDeferredValue, useMemo, useState } from "react"
import { Search, SquareTerminal } from "@/components/ui/icon"
import { useOpenSession } from "@/components/chat/file-open-context"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { useSessionSearch, useSessions } from "@/hooks/use-sessions"
import { chatSessionDragProps } from "@/routes/chat/chat-session-dnd"
import type { TerminalHostWire } from "@/lib/api-terminals"
import { cn } from "@/lib/utils"
import { NewConsoleMenu, useTerminalHosts } from "./console-hosts"
import { consoleCommand, consoleHost, consoleSections, consoleTitle, matchesConsoleSearch, terminalSessions, type ConsoleSession } from "./console-info"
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

/**
 * The Consoles section's sidebar (plan D10, D15): the terminal sessions, one section per host, each row with what
 * its shell is doing; New console (the host menu); and a search. Picking a console opens its tab, or shows it
 * where it is already open, through the workspace's session opener: a console tab is a session tab, bare id and
 * all. It changes nothing else: no tab is opened, closed or moved by showing this list.
 */
export function ConsolesSidebar({ onOpenBeside }: { onOpenBeside?: (sessionId: string) => void }) {
  const open = useOpenSession()
  const focusedTabId = useContext(TabHostContext)?.focusedTabId ?? null
  const { data: sessions } = useSessions()
  const { data: hostList } = useTerminalHosts()
  const hosts = hostList?.enabled ? hostList.hosts : EMPTY_HOSTS
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query)
  const searching = deferredQuery.trim().length > 0
  // The sessions page holds a bounded window of each group; the gateway's search reaches the rest.
  const { data: searchResults } = useSessionSearch(deferredQuery)
  const live = useConsoleLiveMap()

  const sections = useMemo(() => {
    const loaded = terminalSessions(sessions)
    if (!searching) return consoleSections(loaded, hosts)
    const seen = new Set(loaded.map((session) => session.id))
    const found = terminalSessions(searchResults).filter((session) => !seen.has(session.id))
    const matching = [...loaded, ...found].filter((session) =>
      found.includes(session) || matchesConsoleSearch(session, consoleHost(session, hosts), deferredQuery))
    return consoleSections(matching, hosts)
  }, [deferredQuery, hosts, searchResults, searching, sessions])

  const hostOf = (session: ConsoleSession) => consoleHost(session, hosts)
  const empty = sections.length === 0
  return (
    <aside aria-label="Consoles" data-consoles-sidebar className="flex h-full min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2 pt-3">
        <h2 className="flex-1 text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Consoles</h2>
        <NewConsoleMenu hosts={hosts} onOpen={open} onOpenBeside={onOpenBeside} />
      </div>
      <label className="mx-3 mb-2 flex h-9 items-center gap-2 rounded-lg bg-[var(--fill-tertiary)] px-2.5 text-[var(--text-tertiary)] focus-within:outline focus-within:outline-2 focus-within:outline-[var(--accent)]">
        <Search aria-hidden className="size-3.5 shrink-0" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search consoles"
          placeholder="Search consoles"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
        />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sections.map((section) => (
          <section key={section.hostId} aria-label={section.label} data-console-host={section.hostId} className="pb-2">
            <h3 className="flex items-center gap-2 px-2 pb-1 pt-2 text-[length:var(--text-caption2)] font-[var(--weight-medium)] text-[var(--text-tertiary)]">
              <span className="truncate">{section.label}</span>
              <span className="ml-auto tabular-nums text-[var(--text-quaternary)]">{section.consoles.length}</span>
            </h3>
            {section.consoles.map((session) => (
              <ConsoleRow
                key={session.id}
                session={session}
                host={hostOf(session)}
                live={live.get(session.id)}
                current={focusedTabId === session.id}
                onOpen={open}
              />
            ))}
          </section>
        ))}
        {empty ? (
          <p className="px-2 pt-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
            {searching
              ? "No consoles match."
              : hostList && !hostList.enabled
                ? hostList.disabledReason ?? "Consoles are off."
                : "No consoles yet. New console opens a shell on one of the hosts."}
          </p>
        ) : null}
      </div>
    </aside>
  )
}
