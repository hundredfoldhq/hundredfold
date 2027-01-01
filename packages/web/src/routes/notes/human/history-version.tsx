// An earlier version as the note was, read only, over the note's words. Nothing changes until Restore is asked for and
// confirmed.
import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { ChevronLeft } from "@/components/ui/icon"
import { HUMAN_NOTES_KEY } from "../people"
import { noteVersion, type NoteVersion } from "./api"
import { RestoreDialog } from "./restore-dialog"
import { versionTime } from "./undo-changes"
import { NOTE_COLUMN, NoteWords } from "./words"

interface HistoryVersionProps {
  id: string
  version: { id: string; at: string }
  canEdit: boolean
  busy: boolean
  onBack(): void
  onRestore(): void
}

function Words({ data, failed }: { data: NoteVersion | undefined; failed: boolean }) {
  if (data && data.markdown !== null) {
    return (
      <div className={`${NOTE_COLUMN} pb-10 pt-4`}>
        <p className="m-0 break-words pl-[9px] text-[length:var(--text-title1)] font-[var(--weight-bold)] text-[var(--text-primary)]">{data.title || "Untitled"}</p>
        <NoteWords markdown={data.markdown} pictures />
      </div>
    )
  }
  const why = data ? "This version cannot be shown here." : failed ? "This version could not be loaded." : "Opening this version…"
  return <p role="status" className="m-0 p-6 text-center text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{why}</p>
}

export function HistoryVersion({ id, version, canEdit, busy, onBack, onRestore }: HistoryVersionProps) {
  const [asking, setAsking] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [version.id])
  const opened = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id, "versions", version.id], queryFn: () => noteVersion(id, version.id), gcTime: 0, retry: false })
  return (
    <section aria-label="Earlier version" data-note-version className="absolute inset-y-0 left-0 right-80 z-20 flex flex-col bg-[var(--bg)] @max-[720px]/row:right-0">
      <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--separator)] bg-[var(--fill-quaternary)] px-3 py-1">
        <Button variant="ghost" size="sm" onClick={onBack}><ChevronLeft size={16} aria-hidden />Back</Button>
        <h2 ref={heading} tabIndex={-1} className="m-0 min-w-0 flex-1 text-[length:var(--text-footnote)] font-[var(--weight-regular)] text-[var(--text-secondary)] outline-none">
          The note at {versionTime(version.at)}
        </h2>
        {canEdit && <Button size="sm" disabled={busy} onClick={() => setAsking(true)}>Restore this version…</Button>}
      </div>
      <div data-note-version-words className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} aria-label="The note as it was">
        <Words data={opened.data} failed={opened.isError} />
      </div>
      <RestoreDialog at={version.at} open={asking} takeBack="Restoring is a change of its own, and you can take it back." onClose={() => setAsking(false)} onRestore={onRestore} />
    </section>
  )
}
