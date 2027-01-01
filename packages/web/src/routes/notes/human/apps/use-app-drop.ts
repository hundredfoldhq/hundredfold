// An app dragged from the sidebar into an open note.
import { useEffect, useMemo, type DragEvent } from "react"
import type { NoteApps, NoteEditor } from "@/lib/notes-editor"
import { clearPaneTabDrag } from "@/routes/chat/layout/pane-tab-dnd"
import { appForNote, TAKES_APPS } from "./note-drop"

/** What goes on the element round the editor. `editor` is the one to write with, where something may be written. */
export function useAppDrop(editor: NoteEditor | null, apps: NoteApps) {
  const taking = editor?.appDrop
  useEffect(() => {
    if (!taking) return
    window.addEventListener("dragend", taking.out)
    return () => {
      window.removeEventListener("dragend", taking.out)
      taking.out()
    }
  }, [taking])
  return useMemo(() => {
    if (!taking) return {}
    const choice = (event: DragEvent) => {
      const app = appForNote(event)
      return app ? apps.list().find(({ place }) => place.app === app) : undefined
    }
    return {
      [TAKES_APPS]: "",
      onDragOver(event: DragEvent) {
        if (!choice(event)) return taking.out()
        event.preventDefault()
        event.dataTransfer.dropEffect = "copy"
        taking.over({ x: event.clientX, y: event.clientY })
      },
      onDragLeave(event: DragEvent) {
        // Going from one line to the next leaves the first, and WebKit does not say what for.
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        const { clientX: x, clientY: y } = event
        if (x < left || x >= right || y < top || y >= bottom) taking.out()
      },
      onDrop(event: DragEvent) {
        const chosen = choice(event)
        taking.out()
        if (!chosen) return
        event.preventDefault()
        event.stopPropagation()
        clearPaneTabDrag()
        taking.drop({ x: event.clientX, y: event.clientY }, chosen.place)
      },
    }
  }, [taking, apps])
}
