// The links of an open note to other notes: what each is shown as, which notes may be linked to, and what a press does.
// All of it comes from the list of notes the reader's screen already has, which is asked again when a note is renamed or
// is opened or closed to them. No title is asked for by a link's address.
import { useContext, useEffect, useMemo, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { Lock, type IconComponent } from "@/components/ui/icon"
import { findBlockInNote } from "@/lib/find-in-note"
import { noteLinkAddress, noteLinkAt, type IconPaths, type LinkLook, type NoteLinks, type PastedLink } from "@/lib/note-link"
import { agentNoteName, noteAt, noteHref, noteLook, noteTabId } from "../note-address"
import { NOTE_ICONS } from "../note-icon"
import { useHumanNotes } from "../people"
import type { HumanNote } from "../types"

/** The drawings an icon of the app is made of, for what cannot draw the component. */
const pathsOf = (Icon: IconComponent): IconPaths => {
  const { layer, line } = Icon({}).props as IconPaths
  return { layer, line }
}

const iconOf = (id: string, hasCanvas: boolean): IconPaths => pathsOf(NOTE_ICONS[noteLook({ kind: "human", id }, hasCanvas)])

const titleOf = (note: HumanNote): string => note.title || "Untitled"

/** `notes` is the reader's list, and undefined until it is in: nothing is called private before then. */
export function linkLook(notes: readonly HumanNote[] | undefined, id: string): LinkLook {
  if (!notes) return { words: "Note", label: "Link to a note", muted: true, icon: iconOf(id, false) }
  const note = notes.find((one) => one.id === id)
  if (!note) return { words: "Private note", label: "Link to a private note", muted: true, icon: pathsOf(Lock) }
  const title = titleOf(note)
  const icon = iconOf(id, note.hasCanvas)
  // Only its owner's list holds a deleted note, and the note's own page offers to restore it.
  if (note.deletedAt) return { words: `${title} · deleted`, label: `Link to a deleted note: ${title}`, muted: true, icon }
  return { words: title, label: `Link to note: ${title}`, muted: false, icon }
}

/** An address of this app, as the window has it or as a link holds it. One of another is an ordinary link. */
export function pastedLink(text: string): PastedLink | null {
  const here = text.startsWith(`${window.location.origin}/`) ? text.slice(window.location.origin.length) : text
  if (!here.startsWith("/notes/") || /\s/.test(here)) return null
  const target = noteLinkAt(here)
  if (target) return { address: noteLinkAddress(target) }
  const ref = noteAt(here)
  // An agents' note's address is its file's path, so its words are the file's name, which the writer chose to paste.
  // A dot is written as %2E, so that the address stays this app's wherever it is followed.
  return ref?.kind === "agent" ? { address: here.replaceAll(".", "%2E"), words: agentNoteName(ref.path) } : null
}

const newestFirst = (a: HumanNote, b: HumanNote): number => b.updatedAt.localeCompare(a.updatedAt)

/** The same object for as long as the screen stands, so that the editor is not made again when a title changes. */
export function useNoteLinks(): NoteLinks {
  const notes = useHumanNotes().data
  const navigate = useNavigate()
  const host = useContext(TabHostContext)
  const now = useRef({ notes, navigate, host })
  now.current = { notes, navigate, host }
  const listeners = useRef(new Set<() => void>())
  useEffect(() => {
    for (const listener of listeners.current) listener()
  }, [notes])
  return useMemo<NoteLinks>(() => ({
    look: (id) => linkLook(now.current.notes, id),
    choices: () => (now.current.notes ?? [])
      .filter((note) => !note.deletedAt)
      .sort(newestFirst)
      .map((note) => ({ id: note.id, title: titleOf(note), icon: iconOf(note.id, note.hasCanvas) })),
    pasted: pastedLink,
    open({ id, block }, beside) {
      // Kept apart from the address: the tab's address is the note's alone.
      if (block) findBlockInNote(id, block)
      const ref = { kind: "human", id } as const
      if (beside && now.current.host?.beside) now.current.host.beside(noteTabId(ref))
      else void now.current.navigate(noteHref(ref))
    },
    subscribe(listener) {
      listeners.current.add(listener)
      return () => void listeners.current.delete(listener)
    },
  }), [])
}
