// More's Export: the note as a zip of its Markdown with its pictures and files, saved as this app saves any file.
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Download } from "@/components/ui/icon"
import { isSaving, saveWhileSaying } from "@/components/save-link"
import { canSaveFiles } from "@/lib/save-gateway-file"
import type { OpenedNote } from "./api"

/** What the download is called. The gateway names what is inside it. */
const fileName = (title: string): string => `${title.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "-").trim().slice(0, 80) || "Note"}.zip`

const SAID = { waiting: "Exporting…", tooLarge: "This is too large to export here. Export it from a computer instead." }

/** Whoever reads a note may export it. A deleted one is restored first. */
export function ExportItem({ note }: { note: OpenedNote["note"] }) {
  const name = fileName(note.title)
  if (note.deletedAt || !canSaveFiles(name, "application/zip")) return null
  // The zip is made of the note as it is, so what was fetched of it before it changed is not it.
  const file = { url: `/api/human-notes/${encodeURIComponent(note.id)}/export`, name, version: note.updatedAt }
  return (
    <DropdownMenuItem className="min-h-11" disabled={isSaving(file)} onClick={() => saveWhileSaying(file, SAID)}>
      <Download aria-hidden />Export
    </DropdownMenuItem>
  )
}
