import type { NoteSummary } from "./types"

/** The notes of `folder` (every note for null), newest first: what the list shows, and what the page opens by itself. */
export function notesIn(notes: NoteSummary[], folder: string | null): NoteSummary[] {
  return notes
    .filter((note) => folder === null || note.folder === folder)
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}
