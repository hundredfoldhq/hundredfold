import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InlineMessage } from "@/components/ui/inline-message"
import { ChevronLeft, PenSquare, Search } from "@/components/ui/icon"
import type { NoteSummary } from "./types"
import { cn } from "@/lib/utils"
import { Link } from "react-router-dom"
import { openTabDragProps } from "@/routes/chat/layout/pane-tab-dnd"
import { noteHref, noteLook, noteTabId, type NoteRef } from "./note-address"
import { NOTE_ICONS, NOTE_LOOK_NAMES } from "./note-icon"

interface NoteListProps {
  title: string
  notes: NoteSummary[]
  selectedPath: string | null
  query: string
  loading?: boolean
  error?: boolean
  onQueryChange: (query: string) => void
  onCreate: () => void
  createError?: Error | null
  onBack?: () => void
}

function emptyLabelFor({ loading, error, query }: { loading?: boolean; error?: boolean; query: string }): string {
  if (loading) return "Loading notes…"
  if (error) return "Notes could not be loaded."
  return query ? "No notes match this search." : "No notes in this folder yet."
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Recently"
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  }
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday"
  return date.toLocaleDateString([], { month: "short", day: "numeric" })
}

export function SearchField({ query, onQueryChange }: { query: string; onQueryChange: (q: string) => void }) {
  return (
    <label className="relative flex shrink-0 items-center text-[var(--text-tertiary)]">
      <Search size={17} className="pointer-events-none absolute left-3" aria-hidden />
      <span className="sr-only">Search notes</span>
      <Input
        type="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Search"
        className="pl-9"
      />
    </label>
  )
}

/** Why the last New note made none. It stays until the next try. */
export function CreateError({ error, className }: { error: Error | null; className?: string }) {
  if (!error) return null
  return <InlineMessage level="error" className={className}>The note was not created: {error.message}</InlineMessage>
}

/** The phone's note list: a large title, the search field and an inset list, with a floating New note. */
export function NoteList({
  title,
  notes,
  selectedPath,
  query,
  loading,
  error,
  onQueryChange,
  onCreate,
  createError = null,
  onBack,
}: NoteListProps) {
  return (
    <section className="relative flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg)]">
      <header className="px-4 pt-1">
        {onBack && (
          <Button variant="ghost" onClick={onBack} className="-ml-1 mb-1 gap-0.5 px-1 text-[length:var(--text-body)] text-[var(--accent)]">
            <ChevronLeft size={22} aria-hidden />
            <span>Folders</span>
          </Button>
        )}
        <h1 className="px-1 text-[length:var(--text-title1)] font-[var(--weight-bold)] leading-[var(--leading-tight)] tracking-[var(--tracking-tight)]">
          {title}
        </h1>
      </header>
      <div className="px-4 py-3">
        <SearchField query={query} onQueryChange={onQueryChange} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-24">
        {loading || error || notes.length === 0 ? (
          <QuietState label={emptyLabelFor({ loading, error, query })} />
        ) : (
          <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary p-1">
            {notes.map((note) => (
              <NoteRow key={note.path} note={note} selected={selectedPath === note.path} variant="mobile" />
            ))}
          </div>
        )}
      </div>
      {/* Beside the floating button, and clear of it. */}
      <CreateError error={createError} className="pb-8 pl-5 pr-24 pt-2" />
      <Button size="icon-lg" aria-label="New note" onClick={onCreate} className="absolute bottom-5 right-5 size-14 rounded-full shadow-[var(--shadow-overlay)]">
        <PenSquare size={24} aria-hidden />
      </Button>
    </section>
  )
}

/** The sidebar's note rows, or why there are none. */
export function NoteRows({ notes, selectedPath, query, loading, error }: Pick<NoteListProps, "notes" | "selectedPath" | "query" | "loading" | "error">) {
  if (loading || error || notes.length === 0) return <QuietState label={emptyLabelFor({ loading, error, query })} />
  return (
    <>
      {notes.map((note) => (
        <NoteRow key={note.path} note={note} selected={selectedPath === note.path} variant="desktop" />
      ))}
    </>
  )
}

/** A note's link: a press opens it in its tab, and on the desktop it can be dragged to a strip or a pane's edge. */
function NoteRow({ note, selected, variant }: { note: NoteSummary; selected: boolean; variant: "desktop" | "mobile" }) {
  const ref: NoteRef = { kind: "agent", path: note.path }
  const look = noteLook(ref)
  const Icon = NOTE_ICONS[look]
  return (
    <Link
      to={noteHref(ref)}
      aria-current={selected ? "page" : undefined}
      data-note-row={note.path}
      {...(variant === "desktop" ? openTabDragProps(noteTabId(ref)) : null)}
      className={cn(
        "focus-outline flex w-full flex-col justify-center text-left outline-none transition-[scale,background-color] duration-150 active:scale-[0.99]",
        variant === "mobile"
          ? cn("notes-inset-row min-h-[62px] gap-0.5 rounded-[var(--radius-lg)] px-3 py-2.5", selected ? "bg-[var(--accent-fill)]" : "active:bg-[var(--fill-quaternary)]")
          : cn("min-h-[60px] gap-0.5 rounded-[var(--radius-lg)] px-3 py-2.5", selected ? "bg-[var(--accent-fill)]" : "hover:bg-[var(--fill-quaternary)]"),
      )}
    >
      <span className={cn(
        "flex w-full items-center gap-1.5 font-[var(--weight-semibold)] leading-[var(--leading-snug)] text-[var(--text-primary)]",
        variant === "mobile" ? "text-[length:var(--text-body)]" : "text-[length:var(--text-subheadline)]",
      )}>
        <Icon size={14} data-note-icon={look} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />
        <span className="sr-only">{`${NOTE_LOOK_NAMES[look]}: `}</span>
        <span className="truncate">{note.title}</span>
      </span>
      <span className="flex w-full gap-2 text-[length:var(--text-footnote)]">
        <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">{formatUpdatedAt(note.updatedAt)}</span>
        <span className="truncate text-[var(--text-tertiary)]">{note.preview || "No additional text"}</span>
      </span>
    </Link>
  )
}

function QuietState({ label }: { label: string }) {
  return (
    <div className="flex min-h-32 items-center justify-center px-6 text-center text-pretty text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      {label}
    </div>
  )
}
