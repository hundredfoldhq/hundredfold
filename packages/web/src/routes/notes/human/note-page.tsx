// A person's note in its own tab (specs/025-notes-canvas, contracts/screens.md "A human note"): its words first, from an
// ordinary request, then the editor in the same place.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react"
import { createPortal } from "react-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { announceFeaturesChanged } from "@/hooks/use-features"
import { FileText, Shapes } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { ApiError } from "@/lib/api"
import { loadNoteEditor, type NoteEditor } from "@/lib/notes-editor"
import { markInput } from "@/lib/notes-live/input-marks"
import { raiseNotice } from "@/lib/notices"
import { noteHref } from "../note-address"
import { isPhone, useIsDark, useNotesShell } from "../note-shell"
import { NoteUnavailable } from "../note-unavailable"
import { HUMAN_NOTES_KEY } from "../people"
import { NoteUndoRedo } from "../undo-redo"
import { AgentChanges } from "./agent-changes"
import { useFirstNoteWarning } from "../first-note"
import { CanvasBar } from "./canvas-bar"
import { useAppDrop } from "./apps/use-app-drop"
import { useNoteApps } from "./apps/use-note-apps"
import { copyNote, openNote, restoreNote, type OpenedNote } from "./api"
import { EditorHost } from "./editor-host"
import { COVERS_UNDER, NoteHistory, useHistoryShown, type HistoryShown } from "./history"
import { useAskedWords } from "./use-asked-words"
import { NoteMessages, savingLine } from "./messages"
import { CanvasRow } from "./canvas-row"
import { NoteMore } from "./more"
import { NoteOffers } from "./offers"
import { useInternetPictures } from "./pictures"
import { NotePeople } from "./presence"
import { NoteReaders } from "./readers-line"
import { ShareDialog } from "./share-dialog"
import type { LinkEnd } from "@/lib/notes-live/link"
import { AFRESH, type NoteSession, type SessionView } from "./session"
import { holdNote } from "./sessions"
import { NoteTitle, useDocTitle } from "./title"
import { SeenTitle } from "./title-seen"
import { useWaiting, WaitingWords, type Waiting } from "./waiting"
import { NOTE_COLUMN, NoteWords } from "./words"

const NOT_AVAILABLE = "This note is not available."
const NOT_OPENED = "This note could not be opened."

export interface NotePageProps {
  id: string
  tabId: string
}

function useSession(id: string): NoteSession | null {
  const [session, setSession] = useState<NoteSession | null>(null)
  useEffect(() => {
    const { session, release } = holdNote(id)
    setSession(session)
    return release
  }, [id])
  return session?.noteId === id ? session : null
}

function useOpened(id: string) {
  // Kept no longer than it is looked at: the text of a note is not left lying about.
  const opened = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id], queryFn: () => openNote(id), gcTime: 0, retry: (count, error) => !(error instanceof ApiError) && count < 2, refetchOnWindowFocus: "always" })
  // Who can read it can change with nothing said of it, so it is asked again on coming back to it. The query's own notice
  // of that is a tab being shown, which a window beside another never is.
  const { refetch } = opened
  useEffect(() => {
    const ask = () => void refetch()
    window.addEventListener("focus", ask)
    return () => window.removeEventListener("focus", ask)
  }, [refetch])
  return opened
}

type Opened = ReturnType<typeof useOpened>

export default function HumanNotePage({ id, tabId }: NotePageProps) {
  // The editor is fetched beside the note, not after it. A failure is said when it is mounted.
  useEffect(() => { void loadNoteEditor().catch(() => {}) }, [])
  const session = useSession(id)
  const opened = useOpened(id)
  if (!session) return <NoteUnavailable>Opening note…</NoteUnavailable>
  return <Held id={id} tabId={tabId} session={session} opened={opened} />
}

/** A page with no note on it: why, what can be done, and any words that would be lost. */
function Gone({ session, view, children, action }: { session: NoteSession; view: SessionView; children: ReactNode; action?: ReactNode }) {
  const { showList } = useNotesShell()
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="relative z-10 px-4 pt-3 empty:hidden">
        <NoteOffers offers={view.offers} onDismiss={(key) => session.dismiss(key)} />
      </div>
      <NoteUnavailable onShowList={showList} action={action}>{children}</NoteUnavailable>
    </div>
  )
}

function Deleted({ id, session, view }: { id: string; session: NoteSession; view: SessionView }) {
  const client = useQueryClient()
  const restore = useMutation({
    mutationFn: () => restoreNote(id),
    // A new connection, since the last one was closed on the note.
    onSuccess: () => {
      session.again()
      return client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
    },
  })
  return (
    <Gone session={session} view={view} action={<Button disabled={restore.isPending} onClick={() => restore.mutate()}>Restore</Button>}>
      {restore.isError ? "The note was not restored. Try again." : "This note is deleted."}
    </Gone>
  )
}

/** Why there is no note to draw, or null where there is one. */
function without(id: string, session: NoteSession, view: SessionView, opened: Opened): ReactNode {
  const note = opened.data?.note
  const end = view.link.end
  if ((end === "deleted" || note?.deletedAt) && note?.role === "owner") return <Deleted id={id} session={session} view={view} />
  const why = goneBecause(view, opened)
  return why ? <Gone session={session} view={view}>{why}</Gone> : null
}

const GONE: Partial<Record<LinkEnd, string>> = {
  denied: "This note is no longer shared with you.",
  deleted: "This note has been deleted.",
  "signed-out": "You're signed out. Sign in again to go on.",
}

/** What the connection's end says of the note. */
function endedBecause({ link }: SessionView, opened: Opened): string | undefined {
  // The connection is refused alike for a note taken back and for one that was never this reader's, or is not there.
  const neverHere = link.end === "denied" && !link.synced && !opened.data
  return link.end && !neverHere ? GONE[link.end] : undefined
}

function goneBecause(view: SessionView, opened: Opened): string | undefined {
  const ended = endedBecause(view, opened)
  if (ended) return ended
  if (opened.data?.note.deletedAt) return GONE.deleted
  if (opened.error instanceof ApiError && opened.error.status === 404) return NOT_AVAILABLE
  if (opened.data || view.link.synced) return undefined
  return opened.isError ? NOT_OPENED : "Opening note…"
}

function Held({ id, tabId, session, opened }: NotePageProps & { session: NoteSession; opened: Opened }) {
  const view = useSyncExternalStore(session.subscribe, () => session.snapshot)
  useEffect(() => markInput(session.actions), [session])
  // A connection is refused with Notes switched off as well, which a member's app learns only by asking.
  useEffect(() => { if (view.link.end === "denied") announceFeaturesChanged() }, [view.link.end])
  const gone = without(id, session, view, opened)
  return gone ?? <Note id={id} tabId={tabId} session={session} view={view} data={opened.data} />
}

/** The copy of a note that takes no new writer, opened in its own tab. */
function useCopy(id: string) {
  const navigate = useNavigate()
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => copyNote(id),
    onSuccess: ({ note }) => {
      void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
      void navigate(noteHref({ kind: "human", id: note.id }))
    },
    onError: () => raiseNotice({ key: "note-copy", level: "error", title: "The note was not copied. Try again." }),
  })
}

interface NoteProps extends NotePageProps {
  session: NoteSession
  view: SessionView
  data: OpenedNote | undefined
}

/** The folder it is in, or whose it is. */
function where(data: OpenedNote | undefined): string {
  if (!data) return ""
  if (data.note.role !== "owner") return data.note.owner ? `Shared by ${data.note.owner.name}` : "Shared with you"
  return ["My notes", ...data.note.folder.split("/").filter(Boolean)].join(" / ")
}

interface BarProps {
  data: OpenedNote | undefined
  link: SessionView["link"]
  editor: NoteEditor | null
  /** What is said of saving, or of the editor still being got ready. */
  status: string
  canvas: boolean
  onCanvas(): void
  onHistory(): void
  /** Said here on the canvas, where the page's own is not drawn. */
  title: string
  /** For the owner, who alone shares a note. */
  onShare?: () => void
}

function Bar({ data, link, editor, status, canvas, onCanvas, onHistory, title, onShare }: BarProps) {
  return (
    // Above the fade the phone's shell lays over the top of a pane.
    <div className="relative z-10 flex min-h-11 items-center gap-2 px-3">
      <nav aria-label="Where this note is" className="min-w-0 flex-1 truncate text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {where(data)}
        {canvas && <span data-note-canvas-title className="text-[var(--text-primary)]">{where(data) ? " / " : ""}{title}</span>}
      </nav>
      <span data-note-saving role="status" className="shrink-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{status}</span>
      <NotePeople people={link.people} you={link.you} />
      {/* The canvas has its own, in its bar, and on a phone nothing to undo. */}
      <NoteUndoRedo editor={canvas ? null : editor} />
      <Button variant="ghost" size="icon-lg" aria-label={canvas ? "Show as page" : "Show as canvas"} aria-pressed={canvas} className="shrink-0 text-[var(--text-tertiary)]" onClick={onCanvas}>
        {canvas ? <FileText size={18} aria-hidden /> : <Shapes size={18} aria-hidden />}
      </Button>
      {/* On a phone it is in More, the note's one menu there. */}
      {onShare && !isPhone() && <Button variant="ghost" size="sm" className="shrink-0 text-[var(--text-secondary)]" onClick={onShare}>Share</Button>}
      {data && <NoteMore data={data} canvas={canvas} onCanvas={onCanvas} onHistory={onHistory} onShare={isPhone() ? onShare : undefined} />}
    </div>
  )
}

/** Composed text a screen going away has yet to write is written while the editor still stands. */
function useFinishing(session: NoteSession, editor: NoteEditor | null): void {
  useEffect(() => (editor ? session.onFinish(() => editor.finish()) : undefined), [session, editor])
}

/** True once the editor has something to draw and may be asked to. */
const editable = (view: SessionView): boolean => view.link.synced && view.link.end !== "new-app"

/** An end the note is loaded afresh from passes in a moment, and the editor is left as it is until then. */
const readOnlyIn = ({ link }: SessionView): boolean => link.edit === false || (link.status === "ended" && !(link.end && AFRESH.has(link.end)))

/** The editor over one document, and how far it has got. */
function useEditor(session: NoteSession, view: SessionView) {
  const [editor, setEditor] = useState<NoteEditor | null>(null)
  // By document: an editor mounted anew over the same one, as when the right to edit changes, is no first drawing.
  const [drawnDoc, setDrawnDoc] = useState<SessionView["doc"]>()
  const [failed, setFailed] = useState(false)
  const [standing, setStanding] = useState<NoteEditor | null>(null)
  useFinishing(session, editor)
  const drawn = drawnDoc === view.doc
  const live = editable(view) && !failed
  const closed = failed || readOnlyIn(view)
  // Drawn now, and not merely standing: what may be typed into.
  const ready = editor && standing === editor && !closed ? editor : null
  return {
    editor, standing, setEditor, setDrawnDoc, setStanding, failed, setFailed, drawn, live, closed, ready,
    /** The one to write with, where something may be written. */
    write: drawn && !readOnlyIn(view) ? editor : null,
  }
}

/** `closedToAgents`: the note is closed to agents, as a copy of it then is. */
export function Messages({ id, session, view, failed, closedToAgents }: { id: string; session: NoteSession; view: SessionView; failed: boolean; closedToAgents: boolean }) {
  const copy = useCopy(id)
  const first = useFirstNoteWarning()
  return (
    <div data-note-messages className="flex flex-col gap-2 px-3 pb-2 empty:hidden">
      <NoteMessages link={view.link} reloaded={view.reloaded} fileProblem={view.fileProblem} onCopy={() => first.before(() => copy.mutate(), closedToAgents)} copying={copy.isPending} onDismissFile={() => session.files.dismiss()} />
      <NoteOffers offers={view.offers} onDismiss={(key) => session.dismiss(key)} />
      {failed && <NoteFailed />}
      {first.warning}
    </div>
  )
}

interface BodyProps {
  session: NoteSession
  view: SessionView
  data: OpenedNote | undefined
  state: ReturnType<typeof useEditor>
  waiting: Waiting
  onKeep(): void
  canvas: boolean
  onCanvas(): void
}

function useTitleField({ view, data, state, onKeep }: BodyProps) {
  const { editor, write } = state
  const title = useDocTitle(view.doc) ?? data?.note.title ?? ""
  return {
    title,
    field: (
      <>
        <SeenTitle>
          <NoteTitle
            value={title}
            onChange={write ? (next) => { onKeep(); write.setTitle(next) } : undefined}
            onUndo={() => editor?.undo()}
            onRedo={() => editor?.redo()}
            onDone={() => write?.typeAt({ start: true }, "")}
          />
        </SeenTitle>
        <NoteReaders data={data} />
      </>
    ),
  }
}

/** Where the editor shows the title, above the page and scrolled with it. */
function useHeader(): HTMLElement {
  return usePart(`${NOTE_COLUMN} pb-2 pt-4`)
}

/** An element the editor puts in its page, for the screen to draw into. */
function usePart(className: string): HTMLElement {
  return useMemo(() => {
    const element = document.createElement("div")
    element.className = className
    return element
  }, [className])
}

/** The first drawing: what the reader has until the editor has drawn the note itself. */
function FirstDraw({ title, data, at }: { title: ReactNode; data: OpenedNote | undefined; at: Ref<HTMLDivElement> }) {
  // The editor always has room for a scrollbar, so this does too, and the words do not move sideways.
  return (
    <div ref={at} data-note-words className="absolute inset-0 overflow-y-scroll">
      <div className={`${NOTE_COLUMN} pb-2 pt-4`}>{title}</div>
      <div className={`${NOTE_COLUMN} pb-10`}>
        <NoteWords markdown={data?.markdown} apps={data?.apps} />
      </div>
    </div>
  )
}

/** A click in the words while there is no editor to take it. */
function clickedWords(state: BodyProps["state"], waiting: Waiting, scrolled: number) {
  return (event: MouseEvent) => {
    const target = event.target as Element
    // React hands on a click from the list under the title too, which is drawn outside the words.
    if (!event.currentTarget.contains(target)) return
    if (state.ready || state.closed || target.closest("a, input, button")) return
    if (target instanceof HTMLTextAreaElement) waiting.start({ title: target.selectionStart })
    else waiting.start({ x: event.clientX, y: event.clientY }, scrolled)
  }
}

/** Typing keeps the tab. Heard natively, on the way in: React is not told of what the editor cancels. */
function useKeeping(onKeep: () => void): Ref<HTMLDivElement> {
  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = holder.current
    element?.addEventListener("beforeinput", onKeep, true)
    return () => element?.removeEventListener("beforeinput", onKeep, true)
  }, [onKeep])
  return holder
}

interface AroundProps {
  field: ReactNode
  header: HTMLElement
  footer: HTMLElement
  drawn: boolean
  doc: SessionView["doc"]
  onCanvas(): void
}

/** What the screen draws inside the editor's page: the title above it, and what it ends with. */
function Around({ field, header, footer, drawn, doc, onCanvas }: AroundProps) {
  return (
    <>
      {createPortal(field, header)}
      {drawn && createPortal(<CanvasRow doc={doc} onOpen={onCanvas} />, footer)}
    </>
  )
}

/** What agents changed, marked once the editor has drawn the note. */
function Agents({ session, view, data, state, canvas, quiet }: BodyProps & { quiet: boolean }) {
  const stopped = (data?.stopped ?? []).map((one) => one.employee)
  return <AgentChanges id={session.noteId} doc={view.doc} account={view.link.you} ready={state.drawn} canEdit={view.link.edit === true} stopped={stopped} quiet={quiet} onCanvas={canvas} canvas={shownCanvas(state, canvas)} />
}

/**
 * What an open row of the history goes by. The canvas's controls work as soon as its editor stands. A page's editor puts
 * the reader back where they were once it has drawn, so nothing is gone to before that.
 */
const marksBy = (state: BodyProps["state"], canvas: boolean) => (canvas || state.standing === state.editor ? state.editor : undefined)

/** The canvas the note is shown as, once it is drawn. */
const shownCanvas = (state: BodyProps["state"], canvas: boolean) => (canvas ? state.editor?.canvas : undefined)

/** The canvas's bar, once there is a canvas to work. */
function Tools({ view, state, canvas }: BodyProps) {
  const editor = canvas && state.drawn ? state.editor : null
  return editor?.canvas ? <CanvasBar editor={{ ...editor, canvas: editor.canvas }} readOnly={readOnlyIn(view)} viewOnly={isPhone()} /> : null
}

/** The apps the note can draw, those it has drawn, and what takes one dragged over it. */
function useApps(editor: NoteEditor | null, ...note: Parameters<typeof useNoteApps>) {
  const { apps, drawn } = useNoteApps(...note)
  return { apps, drawnApps: drawn, drop: useAppDrop(editor, apps) }
}

function backToPage(show: () => void): void {
  show()
  raiseNotice({ key: "note-canvas", level: "error", title: "The canvas could not be loaded. Reload to try again." })
}

function Body(props: BodyProps) {
  const { session, view, data, state, waiting, onKeep, canvas } = props
  const { live, drawn } = state
  const dark = useIsDark()
  const pictures = useInternetPictures()
  const words = useRef<HTMLDivElement>(null)
  const holder = useKeeping(onKeep)
  const header = useHeader()
  const footer = usePart(`${NOTE_COLUMN} pb-10`)
  const { apps, drawnApps, drop } = useApps(state.write, session.noteId, data?.appStarts)
  const { title, field } = useTitleField(props)
  return (
    // Holds the focus while an editor is replaced, so that what is typed then is not taken for the app's shortcuts.
    <div ref={holder} data-note-body {...drop} tabIndex={-1} className="relative min-h-0 flex-1 outline-none focus-visible:!shadow-none focus-visible:!outline-none" onKeyDown={keepKeys} onClickCapture={pictures.onClickCapture}>
      {pictures.shown}
      {live && (
        <EditorHost
          key={view.doc.clientID}
          doc={view.doc}
          mode={canvas ? "canvas" : "page"}
          readOnly={readOnlyIn(view)}
          canvasViewOnly={isPhone()}
          dark={dark}
          files={session.files}
          header={header}
          footer={footer}
          apps={apps}
          onUnplaced={session.unplaced}
          onEditor={(editor) => { state.setEditor(editor); if (!editor) state.setStanding(null) }}
          onLeaving={waiting.start}
          scrolledTo={() => words.current?.scrollTop ?? 0}
          onDrawn={(editor) => { state.setDrawnDoc(view.doc); state.setStanding(editor) }}
          onFailed={() => state.setFailed(true)}
          onCanvasFailed={() => backToPage(props.onCanvas)}
        />
      )}
      {live && !canvas && <Around field={field} header={header} footer={footer} drawn={drawn} doc={view.doc} onCanvas={props.onCanvas} />}
      {drawnApps}
      {!(live && drawn) && (
        <div onClick={(event) => clickedWords(state, waiting, words.current?.scrollTop ?? 0)(event)}>
          <FirstDraw at={words} data={data} title={live ? <><SeenTitle><NoteTitle value={title} /></SeenTitle><NoteReaders data={data} /></> : field} />
        </div>
      )}
      <WaitingWords {...waiting} />
      <Tools {...props} />
    </div>
  )
}

/** The share dialog, and what opens it: nothing for anybody but the owner. */
function useShare(id: string, view: SessionView, data: OpenedNote | undefined) {
  const [open, setOpen] = useState(false)
  const owner = data?.note.role === "owner"
  return {
    onShare: owner ? () => setOpen(true) : undefined,
    dialog: owner && open
      ? <ShareDialog noteId={id} doc={view.doc} drawnApps={data?.apps?.length ?? 0} waiting={!view.link.synced && !view.link.end} onClose={() => setOpen(false)} />
      : null,
  }
}

/** What the note's words give up to its history: everything while a version is in their place, or where it covers them,
 *  where they keep the upper part while there are lines to show in it. */
function underHistory({ open, viewing, marked }: HistoryShown): string {
  if (!open) return ""
  if (viewing) return "invisible"
  return marked ? "@max-[720px]/row:max-h-[45%]" : "@max-[720px]/row:invisible"
}

const focusMore = (id: string) => () => document.querySelector<HTMLElement>(`[data-note-tab="${CSS.escape(id)}"] [data-note-more]`)?.focus()

/** The title as the note has it, or as it was listed until it does. */
function useShownTitle(doc: SessionView["doc"], data: BodyProps["data"]): string {
  return useDocTitle(doc) || data?.note.title || "Untitled"
}

/**
 * The words a search asks for are shown as their page or their canvas, which it says as it finds them: the history then
 * stops being in front of them. `row` is what holds the note and its history.
 */
function useUncovered(makeWay: (covers: boolean) => void, setCanvas: (canvas: boolean) => void) {
  const row = useRef<HTMLDivElement>(null)
  const showFound = useCallback((canvas: boolean) => {
    makeWay((row.current?.clientWidth ?? 0) < COVERS_UNDER)
    setCanvas(canvas)
  }, [makeWay, setCanvas])
  return { row, showFound }
}

function Note({ id, tabId, session, view, data }: NoteProps) {
  const host = useContext(TabHostContext)
  const state = useEditor(session, view)
  // Typing in a note keeps its tab, as sending in a chat does.
  const keep = useCallback(() => host?.keep?.(tabId), [host, tabId])
  const waiting = useWaiting(state.ready, state.closed, session.unplaced)
  // A note opens as its page.
  const [canvas, setCanvas] = useState(false)
  const onCanvas = useCallback(() => setCanvas((was) => !was), [])
  const title = useShownTitle(view.doc, data)
  const status = waiting.active && !state.ready ? "Getting ready to edit" : savingLine(view.link, session.files.waiting)
  const history = useHistoryShown()
  const { row, showFound } = useUncovered(history.makeWay, setCanvas)
  const share = useShare(id, view, data)
  useAskedWords(id, view.doc, state.drawn, { canvas, showCanvas: showFound, controls: state.editor?.canvas })
  return (
    <div data-note-tab={id} data-note-ready={state.drawn || undefined} className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg)]">
      <Bar data={data} link={view.link} editor={state.drawn && !history.viewing ? state.editor : null} status={status} canvas={canvas} onCanvas={onCanvas} onHistory={history.show} title={title} onShare={share.onShare} />
      {share.dialog}
      <Messages id={id} session={session} view={view} failed={state.failed} closedToAgents={data?.note.closedToAgents === true} />
      {/* Measured only while the history is up: the editor is left as it is the rest of the time. */}
      <div ref={row} className={`relative flex min-h-0 flex-1 ${history.open ? "@container/row" : ""}`}>
        {/* Around both, so that the notices stay the same element, with what they were told, between page and canvas. */}
        <div className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${underHistory(history)}`}>
          <Body session={session} view={view} data={data} state={state} waiting={waiting} onKeep={keep} canvas={canvas} onCanvas={onCanvas} />
          <Agents session={session} view={view} data={data} state={state} waiting={waiting} onKeep={keep} canvas={canvas} onCanvas={onCanvas} quiet={history.open} />
        </div>
        {history.open && <NoteHistory id={id} doc={view.doc} synced={view.link.synced} canEdit={view.link.edit === true} shown={history} canvas={canvas} editor={marksBy(state, canvas)} onClosed={focusMore(id)} />}
      </div>
    </div>
  )
}

/** Only for keys that land on the holder itself: the editor listens further out for its own. */
function keepKeys(event: KeyboardEvent): void {
  if (event.target === event.currentTarget && !event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation()
}

function NoteFailed() {
  return (
    <p role="alert" className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      The editor could not be loaded. <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>Reload</Button>
    </p>
  )
}
