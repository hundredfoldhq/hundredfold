// The quiet line under a note's title: who can read and edit it. Pressing it lists everybody.
import type { KeyboardEvent } from "react"
import { Lock } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { OpenedNote } from "./api"
import { everyReader, NOT_STOPPED, readersLine } from "./readers"

/** The line sits in the editor's page, which would take these for the note's. */
function keepKeys(event: KeyboardEvent): void {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation()
}

/** What the line says of a note, where it has anything to say. */
export function noteReadersLine(data: OpenedNote | undefined): string | null {
  return data?.audience ? readersLine(data.audience, { mayEdit: data.note.role !== "viewer", locked: data.note.locked === true }) : null
}

/** Everyone who can open the note, what each may do, and what is not stopped. */
export function EveryReader({ audience, locked }: { audience: NonNullable<OpenedNote["audience"]>; locked: boolean }) {
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {everyReader(audience, locked).map(({ who, may }, at) => (
          <li key={`${at}-${who}`} className="flex flex-wrap justify-between gap-x-3">
            <span className="font-[var(--weight-medium)] text-[var(--text-primary)]">{who}</span>
            <span className="text-[var(--text-secondary)]">{may}</span>
          </li>
        ))}
      </ul>
      <div className="border-t border-[var(--separator)] pt-3 text-[var(--text-secondary)]">
        <h2 className="m-0 mb-1 text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">What this does not stop</h2>
        {NOT_STOPPED.map((words) => <p key={words} className="m-0 mt-1">{words}</p>)}
      </div>
    </>
  )
}

export function NoteReaders({ data }: { data: OpenedNote | undefined }) {
  const audience = data?.audience
  if (!audience) return null
  const locked = data.note.locked === true
  const line = noteReadersLine(data)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-note-readers
          onKeyDown={keepKeys}
          className="ml-[9px] mt-1 block cursor-pointer rounded-[var(--radius-sm)] border-0 bg-transparent p-0 text-left text-[length:var(--text-footnote)] leading-[var(--leading-snug)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {/* The mark a locked note has in the sidebar. */}
          {locked && <span role="img" aria-label="Locked" className="mr-1 inline-flex align-[-2px]"><Lock size={13} aria-hidden /></span>}
          {line}
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="Who can read and edit this note" align="start" className="flex max-h-[60vh] w-[min(92vw,360px)] flex-col gap-3 overflow-y-auto p-4 text-[length:var(--text-footnote)]">
        <EveryReader audience={audience} locked={locked} />
      </PopoverContent>
    </Popover>
  )
}
