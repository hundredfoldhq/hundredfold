import { useEffect, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"
import { MatchSnippet } from "@/components/global-search/match-snippet"
import { findInNote } from "@/lib/find-in-note"
import { ChevronDown, ChevronRight, EyeOff, Lock, Search, Trash2 } from "@/components/ui/icon"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { Input } from "@/components/ui/input"
import { OptionPills } from "@/components/ui/option-pills"
import { useMember } from "@/hooks/use-principal"
import { cn } from "@/lib/utils"
import { openTabDragProps } from "@/routes/chat/layout/pane-tab-dnd"
import { walkNoteList } from "./list-keys"
import { noteAt, noteHref, noteTabId } from "./note-address"
import { NOTE_ICONS, NOTE_LOOK_NAMES } from "./note-icon"
import { folderOfFile, folderTree, foldersDownTo, newestFirst, type FolderNode, type NoteFilter, type ShelfId, type ShelfNote } from "./shelf-list"
import { chooseFolder, chooseNotes, loadFolds, saveFolds, useNoteChoice } from "./shelf-state"
import { useShelves, type ShelfState } from "./use-shelves"

const FILTERS: { value: NoteFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "mine", label: "Mine" },
  { value: "shared", label: "Shared" },
  { value: "agents", label: "Agents" },
]

const SEARCH_NAMES: Record<NoteFilter, string> = {
  all: "Search all notes",
  mine: "Search my notes",
  shared: "Search shared notes",
  agents: "Search agents’ notes",
}

const NOTHING: Record<ShelfId, string> = {
  mine: "No notes of your own yet.",
  shared: "Nothing has been shared with you.",
  agents: "Agents have no notes yet.",
}

/** What the reader opened by looking: the open note's shelf and folders, and a folder named by the address. */
function useRevealed(openId: string | null, keys: string[]) {
  const signature = keys.join("\n")
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set(keys))
  useEffect(() => {
    if (signature) setRevealed(new Set(signature.split("\n")))
  }, [openId, signature])
  const forget = (key: string) => setRevealed((now) => new Set([...now].filter((one) => one !== key)))
  return { revealed, forget }
}

/** Folded and open, as left on this device; what holds the open note opens by itself. */
function useFolds(openId: string | null, reveal: string[]) {
  const [folds, setFolds] = useState(loadFolds)
  const { revealed, forget } = useRevealed(openId, reveal)
  const isOpen = (key: string, openByDefault: boolean) => revealed.has(key) || (folds[key] ?? openByDefault)
  const set = (key: string, open: boolean) => {
    const next = { ...folds, [key]: open }
    setFolds(next)
    saveFolds(next)
    forget(key)
  }
  return { isOpen, set }
}

type Folds = ReturnType<typeof useFolds>

const indent = (depth: number): CSSProperties => ({ paddingInlineStart: `${10 + depth * 16}px` })

function Mark({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span role="img" aria-label={label} title={label} className="flex shrink-0 text-[var(--text-tertiary)]">{children}</span>
  )
}

/** What a note's row and card say about it besides its name. */
export function NoteMarks({ note }: { note: ShelfNote }) {
  return (
    <>
      {note.locked && <Mark label="Locked"><Lock size={13} aria-hidden /></Mark>}
      {note.closedToAgents && <Mark label="Closed to agents"><EyeOff size={13} aria-hidden /></Mark>}
      {note.deleted && <Mark label="Deleted"><Trash2 size={13} aria-hidden /></Mark>}
    </>
  )
}

interface RowContext {
  openId: string | null
  /** A thumb drives it: taller rows, and nothing to drag to. */
  touch: boolean
}

/** A person's note that a search found opens where the words are. A click for another window or tab leaves this one be. */
function handOn(note: ShelfNote, click: MouseEvent): void {
  if (click.button !== 0 || click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return
  if (note.found?.words && note.ref.kind === "human") findInNote(note.ref.id, note.found.words)
}

/** What a row shows ahead of the match: the list is narrow, and the match has to be in what of the line fits. */
const LEAD = 12

const leadingTo = (snippet: string): string => {
  const at = snippet.indexOf("<mark>")
  return at > LEAD ? `…${snippet.slice(at - LEAD, at).replace(/^\S*\s/, "")}${snippet.slice(at)}` : snippet
}

/** A note's title, and on a search's result the words round what was found. */
function RowWords({ note }: { note: ShelfNote }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate">{note.title}</span>
      {note.found?.snippet && (
        <span data-note-snippet className="block truncate text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          <MatchSnippet snippet={leadingTo(note.found.snippet)} />
        </span>
      )}
    </span>
  )
}

/** A note on one line: its icon and its title. A press opens its tab; on the desktop it can be dragged to one. */
function NoteRow({ note, depth, openId, touch }: RowContext & { note: ShelfNote; depth: number }) {
  const tabId = noteTabId(note.ref)
  const current = tabId === openId
  const Icon = NOTE_ICONS[note.look]
  return (
    <Link
      to={noteHref(note.ref)}
      aria-current={current ? "page" : undefined}
      data-note-row={note.ref.kind === "agent" ? note.ref.path : `people/${note.ref.id}`}
      {...(touch ? null : openTabDragProps(tabId))}
      onClick={(click) => handOn(note, click)}
      style={indent(depth)}
      className={cn(
        "focus-outline flex w-full items-center gap-2 rounded-[var(--radius-md)] pr-2.5 outline-none transition-[background-color] duration-150",
        touch ? "min-h-11 text-[length:var(--text-body)]" : "min-h-8 text-[length:var(--text-subheadline)]",
        note.found && "py-1",
        current ? "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]" : "text-[var(--text-primary)] hover:bg-[var(--fill-quaternary)] active:bg-[var(--fill-quaternary)]",
      )}
    >
      <Icon size={15} data-note-icon={note.look} aria-hidden className={cn("shrink-0", current ? "" : "text-[var(--text-secondary)]")} />
      <span className="sr-only">{`${NOTE_LOOK_NAMES[note.look]}: `}</span>
      <RowWords note={note} />
      <NoteMarks note={note} />
      {note.owner && note.owner.id !== "" && <HumanAvatar name={note.owner.name} size={18} round />}
    </Link>
  )
}

/** A folder or a shelf that opens in place. */
function Fold({ label, open, depth, touch, count, strong = false, onToggle }: {
  label: string
  open: boolean
  depth: number
  touch: boolean
  count?: number
  strong?: boolean
  onToggle: () => void
}) {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      style={indent(depth)}
      className={cn(
        "focus-outline flex w-full items-center gap-2 rounded-[var(--radius-md)] pr-2.5 text-left outline-none hover:bg-[var(--fill-quaternary)]",
        touch ? "min-h-11 text-[length:var(--text-body)]" : "min-h-8 text-[length:var(--text-subheadline)]",
        strong ? "text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-secondary)]" : "font-[var(--weight-medium)] text-[var(--text-secondary)]",
      )}
    >
      {!strong && <Chevron size={14} aria-hidden className="shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className="tabular-nums text-[var(--text-tertiary)]">{count}</span>}
      {strong && <Chevron size={14} aria-hidden className="shrink-0" />}
    </button>
  )
}

interface TreeProps extends RowContext {
  node: FolderNode
  shelf: ShelfId
  depth: number
  folds: Folds
  openByDefault: boolean
  /** A folder was opened or folded by the reader. */
  onFolder?: (path: string, open: boolean) => void
}

/** A folder's folders, then its notes. */
function Tree(props: TreeProps) {
  const { node, shelf, depth, folds, openByDefault, onFolder, openId, touch } = props
  return (
    <ul>
      {node.folders.map((folder) => {
        const key = `${shelf}:${folder.path}`
        const open = folds.isOpen(key, openByDefault)
        return (
          <li key={folder.path}>
            <Fold label={folder.name} open={open} depth={depth} touch={touch} onToggle={() => { folds.set(key, !open); onFolder?.(folder.path, !open) }} />
            {open && <Tree {...props} node={folder} depth={depth + 1} />}
          </li>
        )
      })}
      {node.notes.map((note) => (
        <li key={noteTabId(note.ref)}>
          <NoteRow note={note} depth={depth} openId={openId} touch={touch} />
        </li>
      ))}
    </ul>
  )
}

function Flat({ notes, openId, touch }: RowContext & { notes: ShelfNote[] }) {
  return (
    <ul>
      {notes.map((note) => (
        <li key={noteTabId(note.ref)}><NoteRow note={note} depth={0} openId={openId} touch={touch} /></li>
      ))}
    </ul>
  )
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="px-2.5 py-2 text-pretty text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{children}</p>
}

/** Why a shelf shows no rows, or null when it has some. */
function emptyShelf(state: ShelfState, shelf: ShelfId): string | null {
  if (state.notes.length > 0) return null
  if (state.loading) return "Loading notes…"
  return state.error ? "Notes could not be loaded." : NOTHING[shelf]
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="flex min-h-8 items-center px-2.5 text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-secondary)]">{children}</h3>
}

interface ShelfProps extends RowContext {
  state: ShelfState
  folds: Folds
  /** It is the only shelf shown: the filter says which, so it has no heading of its own. */
  alone: boolean
}

function MyShelf({ state, folds, alone, ...row }: ShelfProps) {
  const empty = emptyShelf(state, "mine")
  return (
    <section aria-label="My notes">
      {!alone && <Heading>My notes</Heading>}
      {empty ? <Quiet>{empty}</Quiet> : <Tree {...row} node={folderTree(state.notes)} shelf="mine" depth={0} folds={folds} openByDefault />}
    </section>
  )
}

/** Left out of the whole list while there is nothing in it. */
function SharedShelf({ state, alone, openId, touch }: ShelfProps) {
  if (!alone && state.notes.length === 0) return null
  const empty = emptyShelf(state, "shared")
  return (
    <section aria-label="Shared with me">
      {!alone && <Heading>Shared with me</Heading>}
      {empty ? <Quiet>{empty}</Quiet> : <Flat notes={newestFirst(state.notes)} openId={openId} touch={touch} />}
    </section>
  )
}

/** Folded to begin with, among the other shelves. */
function AgentShelf({ state, folds, alone, openId, touch }: ShelfProps) {
  const open = alone || folds.isOpen("agents", false)
  const empty = emptyShelf(state, "agents")
  return (
    <section aria-label="Agents’ notes">
      {!alone && (
        <h3>
          <Fold label="Agents’ notes" strong open={open} depth={0} touch={touch} count={open ? undefined : state.notes.length} onToggle={() => folds.set("agents", !open)} />
        </h3>
      )}
      {open && (empty ? <Quiet>{empty}</Quiet> : (
        <Tree
          node={folderTree(state.notes)}
          shelf="agents"
          depth={0}
          folds={folds}
          openByDefault={alone}
          openId={openId}
          touch={touch}
          onFolder={chooseFolder}
        />
      ))}
    </section>
  )
}

/** What a search found, shelf by shelf, with no folders in the way. */
function Found({ shelves, openId, touch }: RowContext & { shelves: [string, ShelfState][] }) {
  const found = shelves.filter(([, state]) => state.notes.length > 0)
  if (found.length === 0) {
    const loading = shelves.some(([, state]) => state.loading)
    const error = shelves.some(([, state]) => state.error)
    return <Quiet>{loading ? "Searching…" : error ? "Notes could not be loaded." : "No notes match this search."}</Quiet>
  }
  return (
    <>
      {found.map(([name, state]) => (
        <section key={name} aria-label={name}>
          {shelves.length > 1 && <Heading>{name}</Heading>}
          <Flat notes={state.notes} openId={openId} touch={touch} />
        </section>
      ))}
    </>
  )
}

/** The open note's tab, and the shelf and folders it is filed in. */
function useOpenNote(mine: ShelfNote[], folder: string | null) {
  const front = noteAt(useLocation().pathname)
  const openId = front ? noteTabId(front) : null
  const reveal: string[] = []
  const path = (shelf: ShelfId, to: string) => foldersDownTo(to).map((one) => `${shelf}:${one}`)
  if (front?.kind === "agent") reveal.push("agents", ...path("agents", folderOfFile(front.path)))
  const own = front?.kind === "human" ? mine.find((note) => noteTabId(note.ref) === openId) : undefined
  if (own) reveal.push(...path("mine", own.folder))
  // A link to a folder of the knowledge folder, as made before folders opened in place.
  if (folder) reveal.push("agents", ...path("agents", folder))
  const agentFolder = front?.kind === "agent" ? folderOfFile(front.path) : null
  useEffect(() => {
    if (agentFolder !== null) chooseNotes({ folder: agentFolder })
  }, [openId, agentFolder])
  return { openId, reveal }
}

/** Its name says what it covers. */
function ShelfSearch({ name, query, onQueryChange, actions }: { name: string; query: string; onQueryChange: (query: string) => void; actions?: ReactNode }) {
  return (
    <div className="flex items-center gap-1 px-3 pb-2">
      <label className="relative flex min-w-0 flex-1 items-center text-[var(--text-tertiary)]">
        <Search size={17} className="pointer-events-none absolute left-3" aria-hidden />
        <span className="sr-only">{name}</span>
        <Input type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder={name} className="text-ellipsis pl-9" />
      </label>
      {actions}
    </div>
  )
}

/**
 * The one list of notes, scrolled as one, with its search and filter: the reader's own, those shared with them, then
 * agents' notes. The sidebar holds it, and on a phone, which has no sidebar, it fills the screen.
 */
export function NoteShelves({ touch = false, folder = null, actions, className }: {
  touch?: boolean
  /** A folder the address names, opened in place. */
  folder?: string | null
  /** Beside the search. */
  actions?: ReactNode
  className?: string
}) {
  const member = useMember() !== null
  const { filter } = useNoteChoice(member)
  const [query, setQuery] = useState("")
  const { mine, shared, agents } = useShelves(query.trim())
  const { openId, reveal } = useOpenNote(mine.notes, folder)
  const folds = useFolds(openId, reveal)
  const shows = (shelf: ShelfId) => filter === "all" || filter === shelf
  const props = { folds, openId, touch, alone: filter !== "all" }

  return (
    <div onKeyDown={walkNoteList} className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <ShelfSearch name={SEARCH_NAMES[filter]} query={query} onQueryChange={setQuery} actions={actions} />
      <OptionPills
        label="Show"
        options={member ? FILTERS.filter((one) => one.value !== "agents") : FILTERS}
        selected={filter}
        touch={touch}
        className="px-3 pb-2"
        onSelect={(value) => chooseNotes({ filter: value as NoteFilter })}
      />
      <div data-note-shelves="" data-scrollable className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pt-1", touch ? "pb-24" : "pb-3")}>
        {query.trim() ? (
          <Found
            openId={openId}
            touch={touch}
            shelves={([["mine", "My notes", mine], ["shared", "Shared with me", shared], ["agents", "Agents’ notes", agents]] as const)
              .flatMap(([id, name, state]) => (state && shows(id) ? [[name, state] as [string, ShelfState]] : []))}
          />
        ) : (
          <>
            {shows("mine") && <MyShelf {...props} state={mine} />}
            {shows("shared") && <SharedShelf {...props} state={shared} />}
            {agents && shows("agents") && <AgentShelf {...props} state={agents} />}
          </>
        )}
      </div>
    </div>
  )
}
