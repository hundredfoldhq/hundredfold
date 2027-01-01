// The editor, in the place of the first drawing once it has drawn the note itself.
import { useEffect, useRef, useState } from "react"
import { loadNoteEditor, type NoteEditor, type NoteEditorOptions } from "@/lib/notes-editor"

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
  /** Told of the editor while it stands, and of null when it is taken away. */
  onEditor(editor: NoteEditor | null): void
  /** Where the first drawing was scrolled to. */
  scrolledTo(): number
  onDrawn(): void
  onFailed(): void
}

export function EditorHost({ doc, readOnly, dark, files, header, onUnplaced, onEditor, scrolledTo, onDrawn, onFailed }: EditorHostProps) {
  const element = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  // Kept over a mount that replaces another, as when the right to edit changes: the reader stays where they were.
  const at = useRef<number | undefined>(undefined)
  const calls = useRef({ onEditor, scrolledTo, onDrawn, onFailed, onUnplaced })
  calls.current = { onEditor, scrolledTo, onDrawn, onFailed, onUnplaced }

  useEffect(() => {
    let editor: NoteEditor | undefined
    let stop = () => {}
    let gone = false
    loadNoteEditor().then(({ mountNoteEditor }) => {
      const host = element.current
      if (gone || !host) return
      editor = mountNoteEditor(host, { doc, mode: "page", readOnly, dark, files, header, onUnplaced: (words) => calls.current.onUnplaced?.(words) })
      stop = whenDrawn(host, () => {
        const view = scroller(host)
        if (view) view.scrollTop = at.current ?? calls.current.scrolledTo()
        setShown(true)
        calls.current.onDrawn()
      })
      calls.current.onEditor(editor)
    }).catch(() => calls.current.onFailed())
    return () => {
      gone = true
      stop()
      at.current = scroller(element.current)?.scrollTop ?? at.current
      calls.current.onEditor(null)
      const host = element.current
      const focused = host?.contains(document.activeElement)
      editor?.unmount()
      if (focused) host!.closest<HTMLElement>("[data-note-body]")?.focus({ preventScroll: true })
    }
  }, [doc, readOnly, dark, files, header])

  return <div ref={element} className={shown ? "absolute inset-0" : "invisible absolute inset-0"} />
}
