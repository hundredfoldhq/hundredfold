import { useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { Search, SquareTerminal } from "@/components/ui/icon"
import { dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import { useOpenSession } from "@/components/chat/file-open-context"
import { useLayoutTabActions } from "@/components/chat/pane-tabs-context"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { usePinnedSessions, useSessionSearch, useSessions } from "@/hooks/use-sessions"
import { usePins } from "@/hooks/use-pins"
import { chatSessionDragProps } from "@/routes/chat/chat-session-dnd"
import { TabContextMenu } from "@/routes/chat/layout/pane-tab-controls"
import { useRenameChat } from "@/routes/chat/layout/use-rename-chat"
import { TabRenameInput, focusAfterKeyboardEdit, useInlineRename } from "@/routes/chat/layout/tab-rename"
import type { TerminalHostWire } from "@/lib/api-terminals"
import { cn } from "@/lib/utils"
import { NewConsoleMenu, useTerminalHosts } from "./console-hosts"
import { ConsoleDeleteDialog, DeleteConsoleItem, type ConsoleDeleteTarget } from "./console-delete"
import type { SessionDeleteOptions } from "@/components/chat/pane-session-actions"
import { consoleCommand, consoleHost, consoleSections, consoleTitle, matchesConsoleSearch, terminalSessions, type ConsoleSection, type ConsoleSession } from "./console-info"
import { consoleLiveLabel, useConsoleLiveMap, type ConsoleLive } from "./console-live"

const EMPTY_HOSTS: TerminalHostWire[] = []

/** The words a screen reader gets for an exit: the short "Exit 1" on screen spelled out. */
function exitSentence(live: ConsoleLive): string | null {
  return live.state === "exited" && live.code !== null ? `Exited with code ${live.code}` : null
}

function statusTone(live: ConsoleLive): string {
  if (live.state === "running") return "text-[var(--accent-soft-foreground)]"
  if (live.state !== "exited" || live.code === null) return "text-[var(--text-tertiary)]"
  return live.code === 0 ? "text-[var(--success-soft-foreground)]" : "text-[var(--danger-soft-foreground)]"
}

/** A console's state in words, with a dot that only repeats them. Nothing when nothing is known. */
export function ConsoleStatus({ live, className }: { live: ConsoleLive | undefined; className?: string }) {
  const label = consoleLiveLabel(live)
  if (!label || !live) return null
  const spelled = exitSentence(live)
  return (
    <span
      data-console-status={live.state}
      title={spelled ?? undefined}
      className={cn("inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--text-caption2)] font-[var(--weight-medium)]", statusTone(live), className)}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      <span aria-hidden={spelled ? true : undefined}>{label}</span>
      {spelled ? <span className="sr-only">{spelled}</span> : null}
    </span>
  )
}

const ROW_CLASS = "flex min-h-11 w-full items-center gap-2 rounded-[var(--radius-md)] py-1.5 pl-1.5 pr-2 text-left transition-colors"

function ConsoleGlyph({ current, live }: { current: boolean; live: ConsoleLive | undefined }) {
  return (
    <span aria-hidden className={cn(
      "grid size-7 shrink-0 place-items-center rounded-[var(--radius-sm)]",
      current ? "bg-[var(--surface)]" : "bg-[var(--fill-primary)]",
      live?.state === "running" ? "text-[var(--accent-soft-foreground)]" : "text-[var(--text-secondary)]",
    )}>
      <SquareTerminal className="size-4" />
    </span>
  )
}

/**
 * A console's rename, from its row: the same save as its tab's (its session's title), so the row and the tab
 * show the new title together, whether or not the tab is open. An edit ended by the keyboard hands focus back to
 * the row, once the row is drawn again in place of the field.
 */
function useConsoleRename(sessionId: string) {
  const renameSession = useRenameChat()
  const rowRef = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const save = useCallback((title: string) => renameSession(sessionId, title).catch(() => {}), [renameSession, sessionId])
  const edit = useInlineRename(save, () => { refocus.current = true })
  useEffect(() => {
    if (edit.renaming || !refocus.current) return
    refocus.current = false
    focusAfterKeyboardEdit(rowRef.current)
  }, [edit.renaming])
  return { edit, rowRef }
}

/**
 * One console in the list. Its menu (right-click, Shift+F10 or the Menu key, a held touch) is its tab's menu: Rename
 * always, as the title is the console's own; Pin tab or Unpin tab only while its tab is open, as it acts on the tab.
 * A row closes no tab (the page offers none: page.tsx), and adds Delete console of its own. F2 renames, as on the tab.
 */
function ConsoleRow({ session, host, live, current, onOpen, onAskDelete }: {
  session: ConsoleSession
  host: TerminalHostWire | undefined
  live: ConsoleLive | undefined
  current: boolean
  onOpen: (sessionId: string) => void
  onAskDelete?: (target: ConsoleDeleteTarget) => void
}) {
  const command = consoleCommand(host)
  const title = consoleTitle(session)
  const tab = useLayoutTabActions(session.id)
  const { edit, rowRef } = useConsoleRename(session.id)
  const status = <ConsoleStatus live={live} className="shrink-0" />
  if (edit.input) {
    return (
      <div data-console-row={session.id} data-console-renaming="" className={cn(ROW_CLASS, current && "bg-[var(--fill-primary)]")}>
        <ConsoleGlyph current={current} live={live} />
        <TabRenameInput value={title} label="Rename console" {...edit.input} className="text-[length:var(--text-subheadline)]" />
        {status}
      </div>
    )
  }
  return (
    <TabContextMenu actions={tab} onRename={edit.start} after={onAskDelete ? <DeleteConsoleItem onSelect={() => onAskDelete({ id: session.id, title })} /> : undefined}>
      <button
        ref={rowRef}
        type="button"
        data-console-row={session.id}
        aria-current={current ? "true" : undefined}
        onClick={() => onOpen(session.id)}
        onKeyDown={(event) => { if (event.key === "F2" && edit.start) { event.preventDefault(); edit.start() } }}
        // A console drags into the panes like a chat row: it is a session.
        draggable
        {...chatSessionDragProps(session.id)}
        className={cn(ROW_CLASS, current ? "bg-[var(--fill-primary)]" : "hover:bg-[var(--fill-secondary)]")}
      >
        <ConsoleGlyph current={current} live={live} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]", current && "font-[var(--weight-semibold)]")}>{title}</span>
          {command ? <span className="truncate font-[family-name:var(--font-code)] text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">{command}</span> : null}
        </span>
        {status}
      </button>
    </TabContextMenu>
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
    <label className={cn("mx-3 mb-2 flex items-center", phone ? "h-11" : "h-9", " gap-2 rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] px-2.5 text-[var(--text-tertiary)] focus-within:outline focus-within:outline-2 focus-within:outline-[var(--accent)]")}>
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

function HostSection({ section, hosts, focusedTabId, onOpen, onAskDelete }: {
  section: ConsoleSection
  hosts: readonly TerminalHostWire[]
  focusedTabId: string | null
  onOpen: (sessionId: string) => void
  onAskDelete?: (target: ConsoleDeleteTarget) => void
}) {
  const live = useConsoleLiveMap()
  return (
    <section aria-label={section.label} data-console-host={section.hostId} className="pb-2">
      <h3 className="flex items-center gap-2 px-2 pb-1 pt-2 text-[length:var(--text-caption2)] font-[var(--weight-medium)] text-[var(--text-tertiary)]">
        <span className="truncate">{section.label}</span>
        <span className="ml-auto tabular-nums text-[var(--text-tertiary)]">{section.consoles.length}</span>
      </h3>
      {section.consoles.map((session) => (
        <ConsoleRow
          key={session.id}
          session={session}
          host={consoleHost(session, hosts)}
          live={live.get(session.id)}
          current={focusedTabId === session.id}
          onOpen={onOpen}
          onAskDelete={onAskDelete}
        />
      ))}
    </section>
  )
}

/** The chat a new console links to: the one in front, unless that is itself a console. */
function useParentChatId(chatId: string | null | undefined): string | null {
  const { data: sessions } = useSessions()
  if (!chatId) return null
  return terminalSessions(sessions).some((session) => session.id === chatId) ? null : chatId
}

/**
 * The Consoles section's sidebar (plan D10, D15): the terminal sessions, one section per host, each row with what
 * its shell is doing; New console (the host menu); and a search. Picking a console opens its tab, or shows it
 * where it is already open, through the workspace's session opener: a console tab is a session tab, bare id and
 * all. It changes nothing else: no tab is opened, closed or moved by showing this list. On the phone (`phone`) it is
 * the screen More's Consoles opens (routes/phone/list-screen.tsx): full width, under the safe area, with 44px targets.
 * `onDelete` is the page's delete, which a row's Delete console runs once it is confirmed, saying the session is a
 * console (a pinned or searched one may be on no page the page has loaded); absent, no row offers it.
 */
export function ConsolesSidebar({ onOpenBeside, onDelete, chatId, phone = false }: {
  onOpenBeside?: (sessionId: string) => void
  onDelete?: (sessionId: string, options: SessionDeleteOptions) => void
  /** The chat in front when the list is open: a console opened now is linked to it. A console is never a chat. */
  chatId?: string | null
  phone?: boolean
}) {
  const parentChatId = useParentChatId(chatId)
  const open = useOpenSession()
  const focusedTabId = useContext(TabHostContext)?.focusedTabId ?? null
  const [query, setQuery] = useState("")
  const [deleting, setDeleting] = useState<ConsoleDeleteTarget | null>(null)
  const { sections, hosts, emptyText } = useConsoleList(useDeferredValue(query))
  return (
    <aside aria-label="Consoles" data-consoles-sidebar className={cn("flex h-full min-w-0 flex-col", phone && "bg-[var(--sidebar-bg)]")}>
      <div {...dragRegionProps()} data-window-top-row="" className={cn("flex flex-wrap items-center gap-2 px-4 pb-2 pl-[calc(1rem+var(--window-controls-notch))]", phone ? "pt-[max(var(--safe-top),8px)]" : "pt-3")}>
        <h2 {...dragRegionProps()} className={cn("flex-1 font-[var(--weight-semibold)] text-[var(--text-primary)]", phone ? "text-[length:var(--text-title2)]" : "text-[length:var(--text-headline)]")}>Consoles</h2>
        <NewConsoleMenu hosts={hosts} onOpen={open} onOpenBeside={onOpenBeside} chatId={parentChatId} className={phone ? "h-11 px-3" : undefined} />
      </div>
      <ConsoleSearch value={query} onChange={setQuery} phone={phone} />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sections.map((section) => (
          <HostSection key={section.hostId} section={section} hosts={hosts} focusedTabId={focusedTabId} onOpen={open} onAskDelete={onDelete ? setDeleting : undefined} />
        ))}
        {sections.length === 0 ? <p className="px-2 pt-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">{emptyText}</p> : null}
      </div>
      {onDelete ? (
        <ConsoleDeleteDialog target={deleting} onCancel={() => setDeleting(null)} onConfirm={(sessionId) => { setDeleting(null); onDelete(sessionId, { console: true }) }} />
      ) : null}
    </aside>
  )
}
