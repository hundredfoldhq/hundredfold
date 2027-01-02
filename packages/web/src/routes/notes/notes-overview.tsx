// Every note at a glance, following the list's filter: people's notes as cards, agents' notes as a table of files.
import type { MouseEvent, ReactNode } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { PanelLeft } from "@/components/ui/icon"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { useMember } from "@/hooks/use-principal"
import { openTabDragProps } from "@/routes/chat/layout/pane-tab-dnd"
import { noteHref, noteTabId } from "./note-address"
import { NOTE_ICONS, NOTE_LOOK_NAMES } from "./note-icon"
import { NoteMarks } from "./note-shelves"
import { fileName, formatChanged, type NoteFilter, type ShelfNote } from "./shelf-list"
import { useNoteChoice } from "./shelf-state"
import { useShelves, type ShelfState } from "./use-shelves"
import { KeptOutMenu, KeptOutRow } from "./take-on/kept-out-row"

const TITLES: Record<NoteFilter, string> = { all: "Notes", mine: "My notes", shared: "Shared with me", agents: "Agents’ notes" }
/** How many agents' notes the overview of everything shows: the ones changed last. */
const LATEST = 5

function NoteCard({ note }: { note: ShelfNote }) {
  const Icon = NOTE_ICONS[note.look]
  return (
    <Link
      to={noteHref(note.ref)}
      {...openTabDragProps(noteTabId(note.ref))}
      data-note-card={noteTabId(note.ref)}
      className="focus-outline flex h-full min-h-[150px] flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--separator)] p-4 outline-none transition-[background-color] duration-150 hover:bg-[var(--fill-quaternary)]"
    >
      <span className="flex items-start gap-2">
        <span className="min-w-0 flex-1 truncate text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{note.title}</span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
          <NoteMarks note={note} />
          <Icon size={15} data-note-icon={note.look} aria-hidden className="text-[var(--text-secondary)]" />
          <span className="sr-only">{NOTE_LOOK_NAMES[note.look]}</span>
        </span>
      </span>
      <span className="line-clamp-3 break-words text-pretty text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{note.preview || "No additional text"}</span>
      <span className="mt-auto flex items-center gap-1.5 pt-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {note.owner && note.owner.id !== "" ? <HumanAvatar name={note.owner.name} size={18} round /> : null}
        <span className="min-w-0 flex-1 truncate">{note.owner?.name ?? (note.folder || "My notes")}</span>
        <span className="shrink-0 tabular-nums">{formatChanged(note.updatedAt)}</span>
      </span>
    </Link>
  )
}

function Cards({ notes }: { notes: ShelfNote[] }) {
  return (
    <ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr))]">
      {notes.map((note) => <li key={noteTabId(note.ref)} className="min-w-0"><NoteCard note={note} /></li>)}
    </ul>
  )
}

/** A row opens its note wherever it is pressed; its title is the link a keyboard and a drag use. */
function FileRow({ note }: { note: ShelfNote }) {
  const navigate = useNavigate()
  const Icon = NOTE_ICONS[note.look]
  const open = (event: MouseEvent) => {
    // The title's link answers for itself, and a modified press is the browser's.
    if (event.ctrlKey || event.metaKey || event.shiftKey || (event.target as Element).closest("a")) return
    void navigate(noteHref(note.ref))
  }
  return (
    <tr onClick={open} className="cursor-pointer border-t border-[var(--separator)] hover:bg-[var(--fill-quaternary)]">
      <td className="max-w-0 px-3 py-2">
        <Link to={noteHref(note.ref)} {...openTabDragProps(noteTabId(note.ref))} className="focus-outline flex items-center gap-2 rounded-[var(--radius-sm)] text-[var(--text-primary)] outline-none">
          <Icon size={15} data-note-icon={note.look} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{note.title}</span>
        </Link>
      </td>
      <td className="hidden max-w-0 truncate px-3 py-2 font-mono text-[length:var(--text-caption1)] text-[var(--text-secondary)] @xl/overview:table-cell">
        {note.ref.kind === "agent" ? fileName(note.ref.path) : null}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[var(--text-secondary)]">{formatChanged(note.updatedAt)}</td>
    </tr>
  )
}

function Files({ notes }: { notes: ShelfNote[] }) {
  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--separator)]">
      <table className="w-full border-collapse text-left text-[length:var(--text-footnote)]">
        <thead className="bg-surface-secondary text-[var(--text-secondary)]">
          <tr>
            <th scope="col" className="w-[45%] px-3 py-2 font-[var(--weight-medium)]">Note</th>
            <th scope="col" className="hidden w-[40%] px-3 py-2 font-[var(--weight-medium)] @xl/overview:table-cell">File</th>
            <th scope="col" className="px-3 py-2 text-right font-[var(--weight-medium)]">Changed</th>
          </tr>
        </thead>
        <tbody>{notes.map((note) => <FileRow key={noteTabId(note.ref)} note={note} />)}</tbody>
      </table>
    </div>
  )
}

/** A shelf of the overview: its notes, or why it has none. */
function Section({ name, heading, state, empty, children }: {
  name: string
  heading: boolean
  state: ShelfState
  empty: string
  children: ReactNode
}) {
  const quiet = state.notes.length > 0 ? null : state.loading ? "Loading notes…" : state.error ? "Notes could not be loaded." : empty
  return (
    <section aria-label={name} className="mt-6">
      {heading && <h2 className="mb-2 text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-secondary)]">{name}</h2>}
      {quiet ? <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{quiet}</p> : children}
    </section>
  )
}

/** The shelves the filter shows. Shared with me is left out of everything while there is nothing in it. */
function Shelves({ filter }: { filter: NoteFilter }) {
  const { mine, shared, agents } = useShelves()
  const all = filter === "all"
  const shows = (shelf: NoteFilter) => all || filter === shelf
  return (
    <>
      {shows("mine") && (
        <Section name="My notes" heading={all} state={mine} empty="No notes of your own yet.">
          <Cards notes={mine.notes} />
        </Section>
      )}
      {shows("shared") && !(all && shared.notes.length === 0) && (
        <Section name="Shared with me" heading={all} state={shared} empty="Nothing has been shared with you.">
          <Cards notes={shared.notes} />
        </Section>
      )}
      {agents && shows("agents") && (
        <Section name="Agents’ notes" heading={all} state={agents} empty="Agents have no notes yet.">
          <Files notes={all ? agents.notes.slice(0, LATEST) : agents.notes} />
        </Section>
      )}
    </>
  )
}

export function NotesOverview({ onShowList }: { onShowList?: () => void }) {
  const member = useMember() !== null
  const { filter } = useNoteChoice(member)

  return (
    <div data-notes-overview={filter} data-scrollable className="relative min-h-0 flex-1 overflow-y-auto @container/overview">
      {onShowList && (
        <Button variant="ghost" size="icon" aria-label="Show the note list" onClick={onShowList} className="absolute left-2 top-2 text-[var(--text-tertiary)]">
          <PanelLeft size={18} aria-hidden />
        </Button>
      )}
      <KeptOutMenu className="absolute right-2 top-2" />
      <div className="mx-auto w-full max-w-[1000px] px-5 pb-12 pt-12 @xl/overview:px-12">
        <h1 className="text-[length:var(--text-title1)] font-[var(--weight-bold)] leading-[var(--leading-tight)] tracking-[var(--tracking-tight)]">{TITLES[filter]}</h1>
        <KeptOutRow className="mt-4" />
        <Shelves filter={filter} />
      </div>
    </div>
  )
}
