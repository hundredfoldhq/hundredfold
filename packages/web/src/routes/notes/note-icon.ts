// The one place that says which icon a note has. The sidebar, the tabs, their previews, the overview and the phone's
// row of tabs all ask here, so a note never looks like two things.
import { FileMd, FileText, Shapes, type IconComponent } from "@/components/ui/icon"
import type { NoteLook } from "./note-address"

export const NOTE_ICONS: Record<NoteLook, IconComponent> = { page: FileText, canvas: Shapes, markdown: FileMd }

/** What an icon says in words, for a screen reader. */
export const NOTE_LOOK_NAMES: Record<NoteLook, string> = { page: "Page", canvas: "Page with a canvas", markdown: "Markdown file" }
