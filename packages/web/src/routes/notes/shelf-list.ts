// What the sidebar's list and the overview are made of: the reader's notes, those shared with them, and agents' files.
import { matcher } from "@/lib/find-in-note"
import { noteLook, type NoteLook, type NoteRef } from "./note-address"
import type { HumanNote, NoteSummary } from "./types"

export type NoteFilter = "all" | "mine" | "shared" | "agents"
export type ShelfId = Exclude<NoteFilter, "all">

export interface ShelfNote {
  ref: NoteRef
  title: string
  preview: string
  /** "" at the top. */
  folder: string
  updatedAt: string
  look: NoteLook
  /** Whose it is, for a note shared with the reader. */
  /** `id` is "" where the account it was has been removed. */
  owner?: { id?: string; name: string }
  locked?: boolean
  closedToAgents?: boolean
  deleted?: boolean
  /** On a search's result: the words round the first match, and the words asked for where its page is to open at them. */
  found?: { snippet?: string; words?: string }
}

export interface FolderNode {
  path: string
  name: string
  folders: FolderNode[]
  notes: ShelfNote[]
}

export function agentNote(note: NoteSummary): ShelfNote {
  const ref: NoteRef = { kind: "agent", path: note.path }
  return { ref, title: note.title, preview: note.preview, folder: note.folder, updatedAt: note.updatedAt, look: noteLook(ref), found: note.found }
}

export function humanNote(note: HumanNote): ShelfNote {
  const ref: NoteRef = { kind: "human", id: note.id }
  return {
    ref,
    title: note.title || "Untitled",
    preview: note.preview,
    folder: note.folder,
    updatedAt: note.updatedAt,
    look: noteLook(ref, note.hasCanvas),
    owner: note.role === "owner" ? undefined : note.owner ?? { name: "Somebody else" },
    locked: note.locked,
    closedToAgents: note.closedToAgents,
    deleted: Boolean(note.deletedAt),
  }
}

export const newestFirst = (notes: ShelfNote[]): ShelfNote[] => notes.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))

/** Notes with a word in their title first, each group as it was: the order of a search (FR-016). */
export function titledFirst(notes: ShelfNote[], query: string): ShelfNote[] {
  const matches = matcher(query)
  if (!matches) return notes
  const titled = new Set(notes.filter((note) => matches(note.title)))
  return [...titled, ...notes.filter((note) => !titled.has(note))]
}

/** A folder and every folder above it, outermost first. */
export function foldersDownTo(folder: string): string[] {
  const parts = folder.split("/").filter(Boolean)
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"))
}

/** The notes as the folders they are filed in: folders by name, notes newest first. */
export function folderTree(notes: ShelfNote[]): FolderNode {
  const root: FolderNode = { path: "", name: "", folders: [], notes: [] }
  const nodes = new Map<string, FolderNode>([["", root]])
  for (const note of newestFirst(notes)) {
    let parent = root
    for (const path of foldersDownTo(note.folder)) {
      let node = nodes.get(path)
      if (!node) {
        node = { path, name: path.slice(path.lastIndexOf("/") + 1), folders: [], notes: [] }
        nodes.set(path, node)
        parent.folders.push(node)
      }
      parent = node
    }
    parent.notes.push(note)
  }
  for (const node of nodes.values()) node.folders.sort((a, b) => a.name.localeCompare(b.name))
  return root
}

/** An agent note's file, as named within the knowledge folder. */
export const fileName = (path: string): string => path.replace(/^knowledge\//, "")

/** The folder an agent note's file is in, "" at the top. */
export function folderOfFile(path: string): string {
  const name = fileName(path)
  return name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : ""
}

/** When a note changed: the time today, "Yesterday", or the day. */
export function formatChanged(value: string, now = new Date()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Recently"
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday"
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric"
  return date.toLocaleDateString([], { day: "numeric", month: "short", year })
}
