// The editor, in the place of the first drawing once it has drawn the note itself.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { holdHistory, loadNoteEditor, type NoteEditor, type NoteEditorOptions, type NotePlace } from "@/lib/notes-editor"
import { useNoteLinks } from "./use-note-links"

/** Whether the editor has drawn the note's blocks. */
const drawn = (host: HTMLElement): boolean => host.querySelector("affine-note, affine-page-root [data-block-id]") !== null

function whenDrawn(host: HTMLElement, then: () => void): () => void {
  let frame = 0
  const look = () => {
    if (drawn(host)) then()
    else frame = requestAnimationFrame(look)
  }
  frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}

const scroller = (host: HTMLElement | null) => host?.querySelector<HTMLElement>(".affine-page-viewport")

export interface EditorHostProps extends Omit<NoteEditorOptions, "mode"> {
  mode?: NoteEditorOptions["mode"]
  /** Told of the editor while it stands, and of null when it is taken away. */
  onEditor(editor: NoteEditor | null): void
  /** The editor is going while the person is typing in the note. */
  onLeaving(place: NotePlace): void
  /** Where the first drawing was scrolled to. */
  scrolledTo(): number
  /** Told of the editor once it has drawn the note. */
  onDrawn(editor: NoteEditor): void
  onFailed(): void
  /** The canvas's own code could not be fetched. The page's editor is as good as ever. */
  onCanvasFailed?(): void
}

export function EditorHost({ doc, mode = "page", readOnly, canvasViewOnly, dark, files, header, footer, apps, onUnplaced, onEditor, onLeaving, scrolledTo, onDrawn, onFailed, onCanvasFailed }: EditorHostProps) {
  const element = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  const links = useNoteLinks()
  // Kept over a mount that replaces another, as when the right to edit changes: the reader stays where they were.
  const at = useRef<number | undefined>(undefined)
  const calls = useRef({ onEditor, onLeaving, scrolledTo, onDrawn, onFailed, onCanvasFailed, onUnplaced })
  calls.current = { onEditor, onLeaving, scrolledTo, onDrawn, onFailed, onCanvasFailed, onUnplaced }

  // Over every editor of this document, and let go after the last of them has been taken away.
  useEffect(() => holdHistory(doc), [doc])

  // Torn down before the page is redrawn, while the caret can still be asked for.
  useLayoutEffect(() => {
    let editor: NoteEditor | undefined
    let stop = () => {}
    let gone = false
    loadNoteEditor(mode).then(({ mountNoteEditor }) => {
      const host = element.current
      if (gone || !host) return
      editor = mountNoteEditor(host, { doc, mode, readOnly, canvasViewOnly, dark, files, header, footer, apps, links, onUnplaced: (words) => calls.current.onUnplaced?.(words) })
      stop = whenDrawn(host, () => {
        const view = scroller(host)
        if (view) view.scrollTop = at.current ?? calls.current.scrolledTo()
        setShown(true)
        calls.current.onDrawn(editor!)
      })
      calls.current.onEditor(editor)
    }).catch(() => {
      if (mode === "page") return calls.current.onFailed()
      if (!gone) calls.current.onCanvasFailed?.()
    })
    return () => {
      gone = true
      stop()
      at.current = scroller(element.current)?.scrollTop ?? at.current
      calls.current.onEditor(null)
      const place = editor?.place()
      if (place) calls.current.onLeaving(place)
      editor?.unmount()
    }
  }, [doc, mode, readOnly, canvasViewOnly, dark, files, header, footer, apps, links])

  return <div ref={element} className={shown ? "absolute inset-0" : "invisible absolute inset-0"} />
}
