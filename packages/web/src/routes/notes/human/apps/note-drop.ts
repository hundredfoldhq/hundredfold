// Whether an app dragged from the sidebar is the note's to take. The panes ask it too, and leave it to the note, as they leave a
// chat to the composer. Near the sides and the foot of a note it opens beside it instead.
import type { DragEvent } from "react"
import { parseCustomAppDragId } from "@/apps/app-tabs"
import { tabOnlyDragId } from "@/routes/chat/layout/pane-tab-dnd"

/** On a note that can be edited and has its editor. */
export const TAKES_APPS = "data-note-takes-apps"
const EDGE = 48

export function appForNote({ dataTransfer, target, clientX, clientY }: Pick<DragEvent, "dataTransfer" | "target" | "clientX" | "clientY">): string | null {
  const note = target instanceof Element ? target.closest(`[${TAKES_APPS}]`) : null
  const dragged = note && tabOnlyDragId(dataTransfer)
  if (!dragged) return null
  const { left, right, bottom } = note.getBoundingClientRect()
  return clientX >= left + EDGE && clientX < right - EDGE && clientY < bottom - EDGE ? parseCustomAppDragId(dragged) : null
}
