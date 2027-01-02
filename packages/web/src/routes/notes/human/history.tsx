// A note's history, from its More menu (specs/025-notes-canvas: FR-008, FR-017, User Story 6): a list beside the note,
// over it where there is no room, and an earlier version in the note's place while it is looked at.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { useQuery } from "@tanstack/react-query"
import type * as Y from "yjs"
import type { NoteEditor } from "@/lib/notes-editor"
import { useAgentEmoji } from "@/components/ui/agent-emoji"
import { Button } from "@/components/ui/button"
import { X } from "@/components/ui/icon"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { HUMAN_NOTES_KEY } from "../people"
import { noteChanges, noteVersions, type NoteChange } from "./api"
import { HistoryList, type Marked } from "./history-list"
import { HistoryVersion } from "./history-version"
import { byDay, historyItems, type Words } from "./history-words"
import { did, hadDone, inOrder, markStyles, touched, UNNAMED, wordedFrom, type Touched } from "./marks"
import { outcomeLine } from "./undo-changes"
import { blockElement } from "./use-agent-changes"
import { RESTORE, useHistoryActions, type HistoryActions } from "./use-history-actions"

export interface Version {
  id: string
  at: string
}

interface Open {
  viewing: Version | null
  marked: Marked | null
}

/** Whether a note's history is shown, the version being looked at, and the lines the open row points at. */
export function useHistoryShown() {
  const [shown, setShown] = useState<Open | null>(null)
  const mark = useCallback((marked: Marked | null) => setShown((was) => was && { ...was, marked }), [])
  /** Something in the note is to be seen: a version is left, and a history that `covers` the note is closed. */
  const makeWay = useCallback((covers: boolean) => setShown((was) => (was && !covers ? { ...was, viewing: null } : null)), [])
  return {
    open: !!shown,
    viewing: shown?.viewing ?? null,
    marked: shown?.marked ?? null,
    mark,
    makeWay,
    show: () => setShown({ viewing: null, marked: null }),
    view: (viewing: Version | null) => setShown((was) => ({ marked: was?.marked ?? null, viewing })),
    close: () => setShown(null),
  }
}

export type HistoryShown = ReturnType<typeof useHistoryShown>

/** Where the note's row is narrower than this, its history covers the note: the `max-[720px]/row` of the styles here. */
export const COVERS_UNDER = 720

interface NoteHistoryProps {
  id: string
  doc: Y.Doc
  /** The note has arrived in `doc`. Until it has, and where it cannot, nothing is counted in it. */
  synced: boolean
  canEdit: boolean
  shown: HistoryShown
  /** The note is shown as its canvas. */
  canvas?: boolean
  /** The editor an open row's line is gone to by: null with none, and undefined while a page's is still drawing. */
  editor?: NoteEditor | null
  /** Where the focus goes back to. */
  onClosed(): void
}

/** Asked again every time it is opened: the reader's own typing since the last answer is in it. */
const FRESH = { gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" } as const

function useHistory(id: string) {
  const changes = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id, "changes"], queryFn: () => noteChanges(id), ...FRESH })
  const versions = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id, "versions"], queryFn: () => noteVersions(id), ...FRESH })
  return {
    changes: changes.data?.changes,
    versions: versions.data?.versions,
    failed: (changes.isError && !changes.data) || (versions.isError && !versions.data),
  }
}

/** How often at most the rows are worded again while the note is typed into. */
const REWORD_MS = 500

/**
 * Goes up when what the rows' words go by has changed in the note (`wordedFrom`), so typing in a line words none of them
 * again, however long the history. `read` holds what they were worded from.
 */
function useLineEdits(doc: Y.Doc, read: RefObject<string>): number {
  const [edits, setEdits] = useState(0)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const heard = () => {
      timer ??= setTimeout(() => {
        timer = undefined
        if (wordedFrom(doc) !== read.current) setEdits((was) => was + 1)
      }, REWORD_MS)
    }
    doc.on("update", heard)
    return () => {
      clearTimeout(timer)
      doc.off("update", heard)
    }
  }, [doc, read])
  return edits
}

/** Each row is looked up in the note as it now is, once for each reading of either. */
function useWords(doc: Y.Doc, synced: boolean, changes: readonly NoteChange[] | undefined): Words {
  const named = useEmployeeNamer()
  const read = useRef("")
  const edits = useLineEdits(doc, read)
  const { found, order } = useMemo(() => {
    const order = inOrder(doc)
    read.current = wordedFrom(doc, order)
    const held = new Map<string, Touched>()
    const found = (of: readonly NoteChange[]) => {
      const key = of.map((change) => change.id).join(" ")
      let touches = held.get(key)
      if (!touches) held.set(key, touches = touched(doc, of, changes ?? [], order))
      return touches
    }
    return { found, order }
  // `edits` and `synced` stand for what the document holds.
  }, [doc, synced, edits, changes])
  return {
    name: (change) => (change.agent && change.by !== UNNAMED ? named(change.by) : change.by),
    edited: (of) => {
      const takenOut = of.every((change) => change.removedOnly)
      // With no note to look in, nothing is said of its lines: every one of them would seem to be gone.
      if (!synced) return takenOut ? "took words out of the note" : "changed the note"
      return of[0]!.undoneBy === null ? did(found(of), takenOut) : hadDone(doc, of, order, takenOut)
    },
    lines: (of) => (synced ? found(of).lines : []),
  }
}

/**
 * Brings the first of the lines into view, and says whether it could: on the page, the first that is drawn there, as one
 * on the canvas alone is not, and none is while the page is still taking the canvas's place.
 */
function goTo(note: string, lines: readonly string[], canvas: NoteEditor["canvas"]): boolean {
  // A canvas does not scroll: its view is moved, by the editor that has drawn it.
  if (canvas) {
    canvas.show(lines[0]!)
    return true
  }
  const element = lines.map((line) => blockElement(note, line)).find((found) => !!found)
  element?.scrollIntoView?.({ block: "center", behavior: "smooth" })
  return !!element
}

/**
 * The open row's lines are marked in the note, as the agents' notice marks them, and as the row is opened the first is
 * brought into view, and again where the note is then shown as its page or its canvas instead. Not again as its lines
 * change, which they do as it is typed into: the reader stays where they are. Where the history covers the note, it makes
 * room for this, and the row stays in sight.
 */
function Marks({ id, doc, marked, panel, canvas, editor }: { id: string; doc: Y.Doc; marked: Marked | null; panel: RefObject<HTMLElement | null> } & Pick<NoteHistoryProps, "canvas" | "editor">) {
  const emoji = useAgentEmoji()
  /** The opening of the row gone to in the view now shown: none, once the other takes its place. */
  const shown = useRef(0)
  useEffect(() => { shown.current = 0 }, [canvas])
  useEffect(() => {
    const view = canvas ? editor?.canvas : undefined
    if (!marked || shown.current === marked.opening || (canvas ? !view : editor === undefined)) return
    panel.current?.querySelector("[data-open]")?.scrollIntoView?.({ block: "nearest" })
    const go = () => { if (goTo(id, marked.lines, view)) shown.current = marked.opening }
    // A frame on: a canvas that has just been given less room learns its size only once it is laid out.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(go) })
    return () => cancelAnimationFrame(frame)
  }, [id, marked, panel, canvas, editor])
  if (!marked) return null
  return <style>{markStyles(id, inOrder(doc), [{ ids: marked.lines, emoji: marked.agent ? emoji(marked.agent) : "" }])}</style>
}

/** What came of the restore made from here, and the way back from it. */
function Restored({ actions }: { actions: HistoryActions }) {
  const outcome = actions.outcomes[RESTORE]
  if (!outcome) return null
  return (
    <div data-note-restored className="flex flex-col items-start gap-1.5 border-b border-[var(--separator)] px-4 py-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      <p className="m-0">{[outcomeLine(outcome), outcome.stopped?.why, ...outcome.notes].filter(Boolean).join(" ")}</p>
      {outcome.restored?.changeId && <Button variant="secondary" size="sm" disabled={actions.busy} onClick={() => void actions.unrestore()}>Take back the restore</Button>}
    </div>
  )
}

/** For a screen reader: what came of the last thing asked. Said from a region that was there before it. */
function Announced({ actions }: { actions: HistoryActions }) {
  const last = actions.asked === undefined ? undefined : actions.outcomes[actions.asked]
  return <p aria-live="polite" className="sr-only">{last ? outcomeLine(last) : ""}</p>
}

interface PanelProps extends Pick<NoteHistoryProps, "doc" | "synced" | "canEdit"> {
  actions: HistoryActions
  history: ReturnType<typeof useHistory>
  onView(version: Version): void
  onMark(marked: Marked | null): void
}

function Listed({ doc, synced, canEdit, actions, history: { changes, versions, failed }, onView, onMark }: PanelProps) {
  const words = useWords(doc, synced, changes)
  const days = useMemo(() => (changes && versions ? byDay(historyItems(changes, versions), new Date()) : undefined), [changes, versions])
  const times = useMemo(() => new Map(versions?.map((one) => [one.id, one.at])), [versions])
  const quiet = "m-0 px-2 py-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]"
  if (failed) return <p role="alert" className={quiet}>The history could not be loaded. Close it and try again.</p>
  if (!days) return <p role="status" className={quiet}>Loading history…</p>
  if (!days.length) return <p className={quiet}>No changes to show.</p>
  return <HistoryList days={days} changes={changes!} words={words} canEdit={canEdit} actions={actions} versions={times} onView={onView} onMark={onMark} />
}

/**
 * A button that is pressed and then goes takes the focus with it, and with that the keys: the row it was in takes it
 * back, or the list where that is no row.
 */
function useHeldFocus(panel: RefObject<HTMLElement | null>, { busy, asked, outcomes }: HistoryActions, changes: readonly NoteChange[] | undefined) {
  const pressed = useRef<string | null>(null)
  useEffect(() => {
    if (busy) pressed.current = asked ?? null
    if (busy || pressed.current === null || document.activeElement !== document.body) return
    const row = panel.current?.querySelector<HTMLElement>(`[data-change="${CSS.escape(pressed.current)}"] button`)
    pressed.current = null
    ;(row ?? panel.current)?.focus({ preventScroll: true })
  }, [panel, busy, asked, outcomes, changes])
}

/** The focus goes to the list when it opens, and back to the row of a version that is left. */
function useFocusInList(viewing: Version | null) {
  const panel = useRef<HTMLElement>(null)
  const left = useRef<string | null>(null)
  useEffect(() => {
    // After the menu it was opened from has handed the focus back.
    const timer = setTimeout(() => panel.current?.focus({ preventScroll: true }), 50)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (viewing) left.current = viewing.id
    else if (left.current) panel.current?.querySelector<HTMLElement>(`[data-version="${CSS.escape(left.current)}"]`)?.focus()
  }, [viewing])
  return panel
}

export function NoteHistory({ id, doc, synced, canEdit, shown, canvas, editor, onClosed }: NoteHistoryProps) {
  const actions = useHistoryActions(id)
  const history = useHistory(id)
  const { viewing, marked } = shown
  const panel = useFocusInList(viewing)
  useHeldFocus(panel, actions, history.changes)
  const { reconcile, outcomes } = actions
  useEffect(() => {
    if (history.changes) reconcile(history.changes)
  }, [history.changes, outcomes, reconcile])
  const close = () => {
    shown.close()
    onClosed()
  }
  const escape = (event: KeyboardEvent) => {
    // A dialog over this is outside it in the page, and has its own.
    if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
    event.preventDefault()
    if (viewing) shown.view(null)
    else close()
  }
  const restore = async (version: Version, readable: boolean) => {
    if (await actions.restore(version.id, version.at, readable)) {
      shown.view(null)
      panel.current?.focus()
    }
  }
  return (
    <div className="contents" onKeyDown={escape}>
      <Marks id={id} doc={doc} marked={marked} panel={panel} canvas={canvas} editor={editor} />
      {viewing && <HistoryVersion id={id} version={viewing} canEdit={canEdit} busy={actions.busy} onBack={() => shown.view(null)} onRestore={(readable) => void restore(viewing, readable)} />}
      <aside ref={panel} tabIndex={-1} aria-label="History" data-note-history className={`z-10 flex w-80 shrink-0 flex-col border-l border-[var(--separator)] bg-[var(--bg)] outline-none focus-visible:!shadow-none focus-visible:!outline-none @max-[720px]/row:absolute @max-[720px]/row:inset-0 @max-[720px]/row:w-auto @max-[720px]/row:border-l-0 ${marked ? "@max-[720px]/row:top-[45%] @max-[720px]/row:border-t" : ""} ${viewing ? "@max-[720px]/row:hidden" : ""}`}>
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-[var(--separator)] pl-4 pr-2">
          <h2 className="m-0 min-w-0 flex-1 text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">History</h2>
          <Button variant="ghost" size="icon-lg" aria-label="Close history" className="text-[var(--text-tertiary)]" onClick={close}><X size={16} aria-hidden /></Button>
        </div>
        <Announced actions={actions} />
        <Restored actions={actions} />
        <div data-note-history-rows data-scrollable className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <Listed doc={doc} synced={synced} canEdit={canEdit} actions={actions} history={history} onView={shown.view} onMark={shown.mark} />
        </div>
      </aside>
    </div>
  )
}
