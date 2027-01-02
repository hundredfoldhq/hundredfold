// More's Export: the note as a zip of its Markdown with its pictures and files, saved as this app saves any file.
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Download } from "@/components/ui/icon"
import { useSave } from "@/components/save-link"
import { canSaveFiles } from "@/lib/save-gateway-file"
import type { OpenedNote } from "./api"

/** What the download is called. The gateway names what is inside it. */
const fileName = (title: string): string => `${title.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "-").trim().slice(0, 80) || "Note"}.zip`

/** Whoever reads a note may export it. A deleted one is restored first. */
export function ExportItem({ note }: { note: OpenedNote["note"] }) {
  const { save } = useSave()
  if (note.deletedAt || !canSaveFiles()) return null
  return (
    <DropdownMenuItem className="min-h-11" onClick={() => save({ url: `/api/human-notes/${encodeURIComponent(note.id)}/export`, name: fileName(note.title) })}>
      <Download aria-hidden />Export
    </DropdownMenuItem>
  )
}
