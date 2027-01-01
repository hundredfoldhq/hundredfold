// A note's history, from its More menu (specs/025-notes-canvas: FR-008, FR-017, User Story 6): a list beside the note,
// over it where there is no room, and an earlier version in the note's place while it is looked at.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { useQuery } from "@tanstack/react-query"
import type * as Y from "yjs"
import { useAgentEmoji } from "@/components/ui/agent-emoji"
import { Button } from "@/components/ui/button"
import { X } from "@/components/ui/icon"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { HUMAN_NOTES_KEY } from "../people"
import { noteChanges, noteVersions, type NoteChange } from "./api"
import { HistoryList, type Marked } from "./history-list"
import { HistoryVersion } from "./history-version"
import { byDay, historyItems, type Words } from "./history-words"
import { did, hadDone, inOrder, markStyles, touched, UNNAMED, type Touched } from "./marks"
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
  return {
    open: !!shown,
    viewing: shown?.viewing ?? null,
    marked: shown?.marked ?? null,
    mark,
    show: () => setShown({ viewing: null, marked: null }),
    view: (viewing: Version | null) => setShown((was) => ({ marked: was?.marked ?? null, viewing })),
    close: () => setShown(null),
  }
}

export type HistoryShown = ReturnType<typeof useHistoryShown>

interface NoteHistoryProps {
  id: string
  doc: Y.Doc
  canEdit: boolean
  shown: HistoryShown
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

/** Each row is looked up in the note once for each reading of the history, and only if it is drawn. */
function useWords(doc: Y.Doc, changes: readonly NoteChange[] | undefined): Words {
  const named = useEmployeeNamer()
  const { found, order } = useMemo(() => {
    const order = inOrder(doc)
    const held = new Map<string, Touched>()
    const found = (of: readonly NoteChange[]) => {
      const key = of.map((change) => change.id).join(" ")
      let touches = held.get(key)
      if (!touches) held.set(key, touches = touched(doc, of, changes ?? [], order))
      return touches
    }
    return { found, order }
  }, [doc, changes])
  return {
    name: (change) => (change.agent && change.by !== UNNAMED ? named(change.by) : change.by),
    edited: (of) => {
      const takenOut = of.every((change) => change.removedOnly)
      return of[0]!.undoneBy === null ? did(found(of), takenOut) : hadDone(doc, of, order, takenOut)
    },
    lines: (of) => found(of).lines,
  }
}

/**
 * The open row's lines are marked in the note, as the agents' notice marks them, and the first brought into view. Where
 * the history covers the note, it makes room for this, and the row stays in sight.
 */
function Marks({ id, doc, marked, panel }: { id: string; doc: Y.Doc; marked: Marked; panel: RefObject<HTMLElement | null> }) {
  const emoji = useAgentEmoji()
  useEffect(() => {
    panel.current?.querySelector("[data-open]")?.scrollIntoView?.({ block: "nearest" })
    const frame = requestAnimationFrame(() => blockElement(id, marked.lines[0]!)?.scrollIntoView?.({ block: "center", behavior: "smooth" }))
    return () => cancelAnimationFrame(frame)
  }, [id, marked, panel])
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
  const last = Object.values(actions.outcomes).at(-1)
  return <p aria-live="polite" className="sr-only">{last ? outcomeLine(last) : ""}</p>
}

interface PanelProps extends Pick<NoteHistoryProps, "doc" | "canEdit"> {
  actions: HistoryActions
  history: ReturnType<typeof useHistory>
  onView(version: Version): void
  onMark(marked: Marked | null): void
}

function Listed({ doc, canEdit, actions, history: { changes, versions, failed }, onView, onMark }: PanelProps) {
  const words = useWords(doc, changes)
  const days = useMemo(() => (changes && versions ? byDay(historyItems(changes, versions), new Date()) : undefined), [changes, versions])
  const times = useMemo(() => new Map(versions?.map((one) => [one.id, one.at])), [versions])
  const quiet = "m-0 px-2 py-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]"
  if (failed) return <p role="alert" className={quiet}>The history could not be loaded. Close it and try again.</p>
  if (!days) return <p role="status" className={quiet}>Loading history…</p>
  if (!days.length) return <p className={quiet}>No changes to show.</p>
  return <HistoryList days={days} changes={changes!} words={words} canEdit={canEdit} actions={actions} versions={times} onView={onView} onMark={onMark} />
}

/** A button that is pressed and then goes takes the focus with it, and with that the keys: the list takes it back. */
function useHeldFocus(panel: RefObject<HTMLElement | null>, busy: boolean, outcomes: HistoryActions["outcomes"]) {
  const pressed = useRef(false)
  useEffect(() => {
    if (busy) pressed.current = true
    if (busy || !pressed.current || document.activeElement !== document.body) return
    pressed.current = false
    panel.current?.focus({ preventScroll: true })
  }, [panel, busy, outcomes])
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

export function NoteHistory({ id, doc, canEdit, shown, onClosed }: NoteHistoryProps) {
  const actions = useHistoryActions(id)
  const history = useHistory(id)
  const { viewing, marked } = shown
  const panel = useFocusInList(viewing)
  useHeldFocus(panel, actions.busy, actions.outcomes)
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
  const restore = async (version: Version) => {
    if (await actions.restore(version.id, version.at)) {
      shown.view(null)
      panel.current?.focus()
    }
  }
  return (
    <div className="contents" onKeyDown={escape}>
      {marked && <Marks id={id} doc={doc} marked={marked} panel={panel} />}
      {viewing && <HistoryVersion id={id} version={viewing} canEdit={canEdit} busy={actions.busy} onBack={() => shown.view(null)} onRestore={() => void restore(viewing)} />}
      <aside ref={panel} tabIndex={-1} aria-label="History" data-note-history className={`z-10 flex w-80 shrink-0 flex-col border-l border-[var(--separator)] bg-[var(--bg)] outline-none focus-visible:!shadow-none focus-visible:!outline-none @max-[720px]/row:absolute @max-[720px]/row:inset-0 @max-[720px]/row:w-auto @max-[720px]/row:border-l-0 ${marked ? "@max-[720px]/row:top-[45%] @max-[720px]/row:border-t" : ""} ${viewing ? "@max-[720px]/row:hidden" : ""}`}>
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-[var(--separator)] pl-4 pr-2">
          <h2 className="m-0 min-w-0 flex-1 text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">History</h2>
          <Button variant="ghost" size="icon-lg" aria-label="Close history" className="text-[var(--text-tertiary)]" onClick={close}><X size={16} aria-hidden /></Button>
        </div>
        <Announced actions={actions} />
        <Restored actions={actions} />
        <div data-note-history-rows data-scrollable className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <Listed doc={doc} canEdit={canEdit} actions={actions} history={history} onView={shown.view} onMark={shown.mark} />
        </div>
      </aside>
    </div>
  )
}
