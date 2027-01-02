import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Search } from "@/components/ui/icon"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useSettings } from "@/routes/settings-provider"
import { findInNote } from "@/lib/find-in-note"
import type { QueryFacetWire, SearchKind } from "@/lib/search-api"
import { CommandList } from "./global-search/command-list"
import { CommandHint, CommandPane } from "./global-search/command-pane"
import { loadCommandMru, recordCommandUse } from "./global-search/command-history"
import { commandRows, searchCommandRows, type CommandRow } from "./global-search/command-rows"
import { KIND_META } from "./global-search/kind-meta"
import { PreviewPane } from "./global-search/preview-pane"
import { QuickCreateTodo } from "./global-search/quick-create-todo"
import { ReadBackLine } from "./global-search/read-back-line"
import { ResultList } from "./global-search/result-list"
import { loadRecent, personNoteOf, saveRecent, type RecentItem } from "./global-search/recents"
import { appRows, recentRows, resultRows, rowTarget, type SearchRow } from "./global-search/rows"
import { useCommandMode } from "./global-search/use-command"
import { useFollowSelection } from "./global-search/use-follow-selection"
import { useGlobalSearch } from "./global-search/use-global-search"
import { useListSelection } from "./global-search/use-list-selection"
import { useNamedRecents } from "./global-search/use-named-recents"
import { literalSearchKeyLabel } from "./global-search/literal-search-key"
import { useSearchKeyboard } from "./global-search/use-search-keyboard"
import { openSearchResult } from "./global-search/static-pages"
import type { SearchMode } from "./search-overlay-context"
import { useTodoWorkbench } from "./global-search/use-todo-workbench"
import { activatePrimary, COMMAND_PREFIX, commandFilter, isCommandQuery, verbForCommand, VERBS, type Verb } from "./global-search/verbs"
import { useAvailableCommands, useRegisterCommands, type CommandHandler, type CommandId } from "@/lib/commands"
import { PRODUCT_NAME } from "@/lib/brand"
import { useOpenTodosTab } from "@/components/chat/file-open-context"

// The palette stays a module rather than becoming `global-search/index.tsx`, so
// `import("./global-search")` and every `@/components/global-search` specifier
// keeps resolving to exactly this file. Its parts live in the sibling directory.
export { STATIC_PAGES, staticPagesFor } from "./global-search/static-pages"

const PALETTE = [
  "flex flex-col overflow-hidden p-0 gap-0 border-0",
  // `sm:max-w-lg` is in the dialog's own base class, so the wide cap needs the
  // same breakpoint to win — a bare max-width loses to it above 640px.
  "top-[88px] translate-y-0 w-[880px] max-w-[calc(100%-2rem)] sm:max-w-[min(880px,calc(100%-2rem))] h-[560px]",
  "rounded-[var(--radius-2xl)]",
  "max-[480px]:top-0 max-[480px]:left-0 max-[480px]:translate-x-0",
  "max-[480px]:h-[100dvh] max-[480px]:w-full max-[480px]:max-w-full max-[480px]:rounded-none",
  // It fills the window there, so it clears what is over the window's top: a notch, or the desktop app's buttons.
  "max-[480px]:pt-[var(--safe-top)]",
].join(" ")

const SCRIM = "bg-[var(--scrim)]"
const PILL = "inline-flex flex-none items-center gap-1.5 rounded-full bg-[var(--accent-fill)] px-2.5 py-1 text-[13px] font-medium text-[var(--accent-soft-foreground)]"
const FOOTER = "flex items-center gap-4 bg-surface-secondary px-5 py-2.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)] max-[480px]:hidden"
const FOOTER_KEY = "font-medium text-[var(--text-tertiary)]"

export type { SearchMode }

export interface GlobalSearchProps {
  initialOpen?: boolean
  /** What it opens on: `commands` is the commands alone, anything else searches everything. */
  initialMode?: SearchMode
  /** Opens narrowed to one kind, with a pill that widens it again. The Todos
   *  filter row opens the palette this way. */
  initialScope?: SearchKind
  /** Seeds the field, so the keystroke that opened the palette is not lost. */
  initialQuery?: string
  /** What was typed before the field could take it, handed over once (`usePaletteTypeAhead`). */
  takeTypedAhead?: () => string
  /** Told when the palette closes itself (Escape, a click outside, a pick), so the shell knows it is not showing. */
  onClosed?: () => void
}

/** The list's place while a form is open: the form is the pane beside it. */
function VerbNote({ verb }: { verb: Verb }) {
  return (
    <p className="px-2.5 pt-4 text-[13.5px] text-[var(--text-tertiary)]" data-testid="command-verb-note">
      {verb.label}. Backspace on an empty field goes back.
    </p>
  )
}

/** The longest a pick waits for the dialog's focus to come back, once its frames have been drawn, before it navigates
 *  regardless. */
const FOCUS_RETURN_WAIT_MS = 150

/** The longest a run waits for the dialog to report its exit. Only for a report that never comes: the exit and the
 *  unmount make their own, and a run made while the box is still up is undone by the focus that returns after it. */
const EXIT_WAIT_MS = 5_000

/** Runs `run` once the dialog's return of focus has happened, if one is coming. React Aria hands focus back to what had
 *  it before, a frame or two after the box is gone (a frame, not a callback, so it cannot be waited on directly), and
 *  only when focus has fallen to the body. So: nothing held focus before the dialog, or focus is already somewhere, is
 *  nothing to wait for; otherwise the first focus that lands is the return, and the timer covers one that never comes. */
function afterFocusReturn(run: () => void, returnExpected: boolean): void {
  if (!returnExpected || (document.activeElement && document.activeElement !== document.body)) {
    run()
    return
  }
  let ran = false
  let focusTimer: ReturnType<typeof setTimeout> | undefined
  let waitTimer: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (ran) return
    ran = true
    cancelAnimationFrame(frame)
    clearTimeout(waitTimer)
    clearTimeout(focusTimer)
    document.removeEventListener("focusin", onFocusIn, true)
    run()
  }
  // After the handlers of that focus: a pane selecting its chat on focus has done so by the time this runs.
  const onFocusIn = () => {
    if (focusTimer === undefined) focusTimer = setTimeout(finish, 0)
  }
  document.addEventListener("focusin", onFocusIn, true)
  // The return takes a frame, or two for a press React Aria reads as virtual (a screen reader's, a scripted one), so
  // the wait starts after them: timed from the close, it runs out before a busy page has drawn, and the pick is undone.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => { waitTimer = setTimeout(finish, FOCUS_RETURN_WAIT_MS) })
  })
}

export function GlobalSearch({ initialOpen = false, initialMode, initialScope, initialQuery, takeTypedAhead, onClosed }: GlobalSearchProps) {
  // Only a dialog that took focus from somewhere hands it back on close; otherwise no focus return is coming.
  const returnFocusExpected = useRef(document.activeElement !== null && document.activeElement !== document.body)
  const { settings } = useSettings()
  const portalName = settings.portalName ?? PRODUCT_NAME
  const [open, setOpen] = useState(initialOpen)
  const [query, setQuery] = useState(initialQuery ?? (initialMode === "commands" ? COMMAND_PREFIX : ""))
  // The verb whose form is open. It is set by picking a command, never by what
  // the field says, so typing alone cannot start one.
  const [verb, setVerb] = useState<Verb | null>(null)
  const [literal, setLiteral] = useState(false)
  const [scope, setScope] = useState<SearchKind | undefined>(initialScope)
  const [recents, setRecents] = useState<RecentItem[]>([])
  const [mru, setMru] = useState<string[]>([])
  const goTo = useNavigate()
  const openTodosTab = useOpenTodosTab()

  const changeOpen = useCallback((next: boolean) => {
    setOpen(next)
    if (next) return
    takeTypedAhead?.()
    setQuery("")
    setVerb(null)
    setLiteral(false)
    setScope(initialScope)
    onClosed?.()
  }, [initialScope, onClosed, takeTypedAhead])

  useEffect(() => {
    if (!open) return
    setRecents(loadRecent())
    setMru(loadCommandMru())
  }, [open])

  // The commands alone, or a verb's form: the palette's own list, with no search behind it. The mark that says so
  // shows as a pill, so the field holds only what was typed.
  const commandsMode = isCommandQuery(query)
  const fieldText = commandFilter(query)
  const argument = verb ? fieldText.trim() : ""
  const typing = !commandsMode && query.trim().length > 0
  const named = useNamedRecents(recents, open)
  const search = useGlobalSearch({ query: commandsMode ? "" : query, scope, literal })
  const rows = useMemo(
    () => (typing ? [...resultRows(search.data?.results), ...appRows(search.data?.apps)] : recentRows(scope ? named.filter(item => item.type === scope) : named)),
    [typing, search.data, named, scope],
  )
  const available = useAvailableCommands()
  // A search over everything lists the commands it names above its results. One narrowed to a kind is over that kind.
  const commandList: CommandRow[] = verb ? []
    : commandsMode ? commandRows(available, fieldText, mru)
    : scope ? []
    : searchCommandRows(available, query, mru)
  const resultList = commandsMode ? [] : rows
  // The two lists read as one: the arrows run from the commands on into the results.
  const [selected, setSelected] = useListSelection(query, commandList.map(item => item.id), resultList.map(item => item.key))
  const command = commandList[selected]
  const row = resultList[selected - commandList.length]
  const mode = useCommandMode(commandsMode, verb, argument, row, open)

  // The selected Todo's write half. Held here rather than in the preview because
  // the result row shows the same live status the preview does. One instance,
  // pointed at the list's selection in find mode and at the command's object in
  // command mode — so assign and move have exactly one implementation.
  const [pickerOpen, setPickerOpen] = useState(false)
  const workbench = useTodoWorkbench(mode ? mode.object : row, setPickerOpen)

  const toggleLiteral = useCallback(() => setLiteral(wasLiteral => !wasLiteral), [])

  /** Open a verb's form. The field is emptied to hold its argument, and the
   *  verb shows as a pill. Also what the verbs' registry handlers do, so a
   *  command run from anywhere lands here. Leaving it goes back to the list it
   *  was picked from. */
  const field = useRef<HTMLInputElement>(null)
  const verbHome = useRef("")
  const enterVerb = useCallback((entered: Verb) => {
    verbHome.current = commandsMode ? COMMAND_PREFIX : ""
    setOpen(true)
    setVerb(entered)
    setQuery(COMMAND_PREFIX)
  }, [commandsMode])
  const leaveVerb = useCallback(() => {
    setVerb(null)
    setQuery(verbHome.current)
    field.current?.focus()
  }, [])
  /** From the commands alone to everything, keeping what was typed. */
  const leaveCommands = () => {
    setQuery(fieldText)
    field.current?.focus()
  }

  // The four verbs are commands like any other: they are listed, filtered and
  // recorded as recently used with the rest, and picking one opens its form.
  const verbHandlers = useMemo(() => {
    const handlers: Partial<Record<CommandId, CommandHandler>> = {}
    for (const entry of VERBS) handlers[entry.commandId] = { run: () => enterVerb(entry) }
    return handlers
  }, [enterVerb])
  useRegisterCommands(verbHandlers)

  // A command that opens a dialog or moves focus must not be fighting the
  // overlay for it, so it runs once the palette has gone, and the palette's own
  // return of focus is over before the command's own begins.
  const pendingRun = useRef<(() => void) | null>(null)
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const runPending = useCallback(() => {
    clearTimeout(pendingTimer.current)
    const run = pendingRun.current
    pendingRun.current = null
    run?.()
  }, [])
  // Whatever is still waiting when the palette is torn down still runs.
  useEffect(() => runPending, [runPending])

  /** Run `run` once the palette is gone: closing, and the dialog's return of focus that follows, come first. */
  const afterClose = useCallback((run: () => void) => {
    clearTimeout(pendingTimer.current)
    pendingRun.current = run
    // Closing reports through `onExited`; the timer is for a close that never does.
    pendingTimer.current = setTimeout(runPending, EXIT_WAIT_MS)
    changeOpen(false)
  }, [changeOpen, runPending])

  // A picked result navigates only once the close is over and focus has been handed back. The dialog returns focus
  // to what had it before, a frame after it is gone, and when that is a chat pane's composer the focus selects the
  // pane and puts that chat back in the URL: a navigation made before the focus lands is the one that gets undone
  // (always in Firefox). Navigating after it, the pane is already the one the route names and its focus is a no-op.
  const words = search.data?.parsed.freeText ?? ""
  const activate = useCallback((target: SearchRow) => {
    const recent = rowTarget(target)
    saveRecent(recent)
    // A person's note opens where the words are, which are handed to its page and kept nowhere.
    const note = target.kind === "note" ? personNoteOf(recent.href) : undefined
    afterClose(() => afterFocusReturn(() => {
      openSearchResult(recent.href, { openTodosTab, navigate: goTo })
      if (note) findInNote(note, words)
    }, returnFocusExpected.current))
  }, [afterClose, goTo, openTodosTab, words])

  const runCommandRow = useCallback((target: CommandRow) => {
    recordCommandUse(target.id)
    setMru(loadCommandMru())
    const entered = verbForCommand(target.id)
    if (entered) {
      enterVerb(entered)
      return
    }
    afterClose(target.command.run)
  }, [afterClose, enterVerb])

  /** `new` hands over to the board's own create dialog, which is a sibling of
   *  the palette rather than a child: the palette closes as it opens, and a
   *  dialog inside a closing one would go with it. */
  const [creating, setCreating] = useState<string | null>(null)
  const startNewTodo = useCallback((title: string) => {
    setCreating(title)
    changeOpen(false)
  }, [changeOpen])

  /** Facet spans index the query the gateway parsed, so that is what is cut. */
  const removeFacet = useCallback((facet: QueryFacetWire) => {
    const base = search.data?.query ?? query
    setQuery(`${base.slice(0, facet.span.start)}${base.slice(facet.span.end)}`.replace(/\s+/g, " ").trim())
  }, [search.data, query])

  const { list, selectByPointer } = useFollowSelection(query, selected, command?.id ?? row?.key, setSelected)

  const handleKeyDown = useSearchKeyboard({
    // An open form is one thing to act on, whatever the list behind it held.
    rowCount: verb ? 1 : commandList.length + resultList.length,
    selectedIndex: selected,
    onMove: setSelected,
    onActivate: () => {
      // An open form: ⏎ hands the field over to it.
      if (verb) activatePrimary(verb)
      else if (command) runCommandRow(command)
      else if (row) activate(row)
    },
    onToggleLiteral: toggleLiteral,
  })

  const loading = typing && search.isFetching && !search.data
  const hint = typing
    ? "Nothing matched. Try fewer words, or search literally."
    : "Type to search Todos, chats, notes, people, cron and skills, or to find a command to run."
  const placeholder = verb ? verb.argumentHint ?? "" : commandsMode ? "Type a command name" : "Search Todos, chats, notes, people, commands…"
  // Commands that matched are an answer, so an empty result list under them says nothing.
  const showResults = !commandsMode && (commandList.length === 0 || loading || rows.length > 0)

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          className={PALETTE}
          overlayClassName={SCRIM}
          showCloseButton={false}
          aria-describedby={undefined}
          onEscapeKeyDown={event => {
            // A workbench picker owns Escape while it is up. It listens on the
            // document in capture and stops the key, which normally never reaches
            // the dialog; if one does not, the overlay stands down here instead,
            // or one Escape closes the picker AND throws the query away with it.
            if (pickerOpen) {
              event.preventDefault()
              return
            }
            // A command list, or a form with nothing typed into it, has no query to
            // clear first: Escape is the way out.
            if (verb) {
              if (!argument) return
              event.preventDefault()
              setQuery(COMMAND_PREFIX)
              return
            }
            if (commandsMode || !query) return
            event.preventDefault()
            setQuery("")
          }}
          onExited={runPending}
          onKeyDown={handleKeyDown}
        >
          {/* The dialog is named by a title; the field is the visible one. */}
          <DialogTitle className="sr-only">Search {portalName}</DialogTitle>

          <div className="flex items-center gap-3 px-5 pb-4 pt-4 max-[480px]:px-4 max-[480px]:pb-3 max-[480px]:pt-3.5">
            <Search size={18} aria-hidden="true" className="flex-none text-[var(--text-tertiary)]" />
            {scope && (
              <button type="button" data-testid="search-scope-pill" onClick={() => setScope(undefined)} className={PILL}>
                {KIND_META[scope].plural}
                <span aria-hidden="true" className="opacity-55">&times;</span>
                <span className="sr-only">Search everything instead</span>
              </button>
            )}
            {verb && (
              <button type="button" data-testid="command-verb-pill" onClick={leaveVerb} className={PILL}>
                {verb.label}
                <span aria-hidden="true" className="opacity-55">&times;</span>
                <span className="sr-only">Back to the list</span>
              </button>
            )}
            {commandsMode && !verb && (
              <button type="button" data-testid="command-mode-pill" onClick={leaveCommands} className={PILL}>
                Commands
                <span aria-hidden="true" className="opacity-55">&times;</span>
                <span className="sr-only">Search everything instead</span>
              </button>
            )}
            <input
              ref={field}
              autoFocus
              onFocus={() => {
                const typed = takeTypedAhead?.()
                if (typed) setQuery(current => current + typed)
              }}
              value={fieldText}
              readOnly={verb !== null && !verb.argumentHint}
              onChange={event => setQuery(commandsMode ? `${COMMAND_PREFIX}${event.target.value}` : event.target.value)}
              onKeyDown={event => {
                // Backspace with nothing left to delete takes the pill away.
                if (!commandsMode || event.key !== "Backspace" || fieldText !== "") return
                event.preventDefault()
                if (verb) leaveVerb()
                else leaveCommands()
              }}
              placeholder={placeholder}
              aria-label={`Search ${portalName}`}
              className="min-w-0 flex-1 bg-transparent text-[21px] tracking-[-0.012em] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] max-[480px]:text-[19px]"
            />
            <span className="flex-none rounded bg-[var(--fill-tertiary)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">esc</span>
          </div>

          {!commandsMode && search.data && (
            <ReadBackLine parsed={search.data.parsed} onRemoveFacet={removeFacet} onToggleLiteral={toggleLiteral} />
          )}

          <div className="flex min-h-0 flex-1 max-[480px]:flex-col">
            {/* The column scrolls, and its options take no focus (the field's arrows choose them), so the column is
                a tab stop of its own: the keyboard can reach it to scroll it. Its focus ring is drawn inside it by a
                non-scrolling frame: the column sits flush with the dialog's clipped edges, so a ring outside it is
                cut away, and an outline on a scroll container paints beneath its own scrolled content. */}
            <div
              data-scroll-frame
              className="relative flex min-h-0 w-[396px] flex-none flex-col after:pointer-events-none after:absolute after:inset-0 after:z-10 after:hidden after:shadow-[inset_0_0_0_2px_var(--focus-ring)] has-[>[data-scrollable]:focus-visible]:after:block max-[480px]:w-full max-[480px]:flex-1"
            >
              <div
                ref={list}
                data-scrollable
                role="region"
                aria-label={commandsMode ? "Commands" : "Results"}
                tabIndex={0}
                className="min-h-0 flex-1 overflow-y-auto px-[10px] pb-[10px] pt-0.5 outline-none! max-[480px]:px-2"
              >
                {verb && <VerbNote verb={verb} />}
                {!verb && (commandsMode || commandList.length > 0) && (
                  <CommandList rows={commandList} selectedIndex={selected} onSelect={selectByPointer} onPick={runCommandRow} />
                )}
                {showResults && (
                  <ResultList
                    rows={rows}
                    selectedIndex={selected - commandList.length}
                    onSelect={index => selectByPointer(index + commandList.length)}
                    onActivate={activate}
                    emptyLabel={typing ? "No results" : "Nothing opened from here yet"}
                    loading={loading}
                    selectedStatus={workbench?.status}
                  />
                )}
              </div>
            </div>
            <div className="min-w-0 flex-1 overflow-y-auto bg-surface-secondary max-[480px]:max-h-[55%] max-[480px]:flex-none max-[480px]:rounded-t-[var(--radius-xl)] max-[480px]:bg-overlay max-[480px]:pt-2.5 max-[480px]:pb-[max(16px,env(safe-area-inset-bottom))] max-[480px]:shadow-overlay">
              <div aria-hidden="true" className="mx-auto mb-3.5 hidden h-1 w-9 rounded-full bg-[var(--fill-primary)] max-[480px]:block" />
              {mode ? (
                <CommandPane mode={mode} workbench={workbench} onCreateTodo={startNewTodo} />
              ) : commandsMode || (command && !search.error) ? (
                <CommandHint />
              ) : (
                <PreviewPane
                  row={row}
                  error={search.error}
                  hint={hint}
                  literal={literal}
                  onSearchLiterally={toggleLiteral}
                  workbench={workbench}
                />
              )}
            </div>
          </div>

          <div className={FOOTER} data-testid="search-footer">
            {verb ? (
              <>
                <span><b className={FOOTER_KEY}>&#9166;</b> {verb.confirms ? "focus the button" : "open the form"}</span>
                <span><b className={FOOTER_KEY}>&#9003;</b> back</span>
                <span><b className={FOOTER_KEY}>esc</b> close</span>
              </>
            ) : commandsMode ? (
              <>
                <span><b className={FOOTER_KEY}>&#8593;&#8595;</b> navigate</span>
                <span><b className={FOOTER_KEY}>&#9166;</b> run</span>
                <span><b className={FOOTER_KEY}>esc</b> close</span>
                <span><b className={FOOTER_KEY}>&#9003;</b> search everything</span>
              </>
            ) : (
              <>
                <span><b className={FOOTER_KEY}>&#8593;&#8595;</b> navigate</span>
                <span><b className={FOOTER_KEY}>&#9166;</b> {command ? "run" : "open"}</span>
                <span><b className={FOOTER_KEY}>{literalSearchKeyLabel()}</b> search literally</span>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {creating !== null && <QuickCreateTodo title={creating} onDone={() => setCreating(null)} />}
    </>
  )
}
