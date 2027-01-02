// An earlier version as the note was, read only, over the note's words. Nothing changes until Restore is asked for and
// confirmed.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { ChevronLeft } from "@/components/ui/icon"
import { noteVersion, type NoteVersion } from "./api"
import { RestoreDialog } from "./restore-dialog"
import { whenWas } from "./history-words"
import { NOTE_COLUMN, NoteWords } from "./words"

interface HistoryVersionProps {
  id: string
  version: { id: string; at: string }
  canEdit: boolean
  busy: boolean
  onBack(): void
  /** `readable`: the version's words are on screen. */
  onRestore(readable: boolean): void
}

const NOT_DRAWN = {
  unreadable: "This version cannot be shown.",
  busy: "This version could not be opened just now. Go back and try again.",
  spent: "Too much was asked of this note just now. Try again in a minute.",
}

const Quiet = ({ children }: { children: ReactNode }) => (
  <p role="status" className="m-0 p-6 text-center text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{children}</p>
)

/** What the text leaves out, said and not left out in silence. */
function leftOut(canvas: boolean, omitted: boolean, canEdit: boolean): string[] {
  const back = (what: string) => (canEdit ? ` Restoring brings ${what} back.` : "")
  return [
    canvas && `The layout of the canvas is not drawn here.${back("it")}`,
    omitted && `Some blocks cannot be shown here.${back("them")}`,
  ].filter((line): line is string => !!line)
}

function Words({ data, failed, canEdit }: { data: NoteVersion | undefined; failed: boolean; canEdit: boolean }) {
  if (!data) return <Quiet>{failed ? "This version could not be loaded." : "Opening this version…"}</Quiet>
  if (data.markdown === null) return <Quiet>{NOT_DRAWN[data.problem]}{canEdit ? " It can still be restored." : ""}</Quiet>
  return (
    <div className={`${NOTE_COLUMN} pb-10 pt-4`}>
      {leftOut(data.canvas, data.omitted, canEdit).map((line) => (
        <p key={line} className="m-0 mb-2 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] px-3 py-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{line}</p>
      ))}
      <p className="m-0 break-words pl-[9px] text-[length:var(--text-title1)] font-[var(--weight-bold)] text-[var(--text-primary)]">{data.title || "Untitled"}</p>
      <NoteWords markdown={data.markdown} apps={data.apps} pictures />
    </div>
  )
}

export function HistoryVersion({ id, version, canEdit, busy, onBack, onRestore }: HistoryVersionProps) {
  const [asking, setAsking] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [version.id])
  // A version never changes, so it is not asked for again while it is looked at: each asking is drawn anew and counted to
  // the reader. Its key is apart from the note's, whose changes ask for everything under that.
  const opened = useQuery({ queryKey: ["human-note-version", id, version.id], queryFn: () => noteVersion(id, version.id), staleTime: Infinity, gcTime: 0, retry: false })
  return (
    <section aria-label="Earlier version" data-note-version className="absolute inset-y-0 left-0 right-80 z-20 flex flex-col bg-[var(--bg)] @max-[720px]/row:right-0">
      <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--separator)] bg-[var(--fill-quaternary)] px-3 py-1">
        <Button variant="ghost" size="sm" onClick={onBack}><ChevronLeft size={16} aria-hidden />Back</Button>
        <h2 ref={heading} tabIndex={-1} className="m-0 min-w-0 flex-1 text-[length:var(--text-footnote)] font-[var(--weight-regular)] text-[var(--text-secondary)] outline-none focus-visible:!shadow-none focus-visible:!outline-none">
          <span className="sr-only">The note as it was: </span>{whenWas(version.at)}
        </h2>
        {canEdit && <Button size="sm" disabled={busy} onClick={() => setAsking(true)}>Restore this version…</Button>}
      </div>
      <div data-note-version-words className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} aria-label="The note as it was">
        <Words data={opened.data} failed={opened.isError} canEdit={canEdit} />
      </div>
      <RestoreDialog at={version.at} open={asking} takeBack="Restoring is a change of its own, and you can take it back." onClose={() => setAsking(false)} onRestore={() => onRestore(typeof opened.data?.markdown === "string")} />
    </section>
  )
}
