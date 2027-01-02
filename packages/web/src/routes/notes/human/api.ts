// The routes a person's note page asks (specs/025-notes-canvas/contracts/gateway.md, "Human notes"). Nothing here is
// kept outside the page's memory (FR-032).
import { api, ApiError, del, get, patch, post, put } from "@/lib/api"
import { authFetch } from "@/lib/auth"
import type { HumanNote } from "../types"
import type { AppStart } from "./apps/starts"

export interface AudienceName { name: string; you?: true }

/** Who can read and edit a note (contracts/gateway.md, "Who can open a note"). */
export interface Audience {
  owner: AudienceName | null
  people: Array<AudienceName & { role: "edit" | "read" }>
  operators?: string[]
  /** The owner accounts, named to a reader signed in to none until the operator's account is confirmed. */
  accounts?: string[]
  /** What a browser signed in to no account has of the note, where one gets in: told until that confirmation. */
  noAccount?: "edit" | "read"
  /** With `noAccount`: sign-in is off, so such a browser is anyone's at the computer the gateway runs on. */
  signInOff?: true
  /** `theirs`: only agents working for one of the people who can open it, each with that person's right. */
  agents: "edit" | "read" | "theirs"
  departments?: { count: number; names?: string[] }
}

export interface OpenedNote {
  audience?: Audience
  /** The agents stopped in this note, told to whoever may edit it. */
  stopped?: Array<{ employee: string }>
  note: HumanNote & { deletedAt?: string | null }
  /** The text for the first draw, or null with why there is none. */
  markdown: string | null
  /** How large each app in the text is, in the order of the text. */
  apps?: Array<{ width: number; height: number }>
  /** What the reader has pressed Start for. Theirs alone. */
  appStarts?: AppStart[]
  problem?: string
}

const route = (id: string) => `/api/human-notes/${encodeURIComponent(id)}`

/** `no-store`: the browser's own cache is storage too. */
export const openNote = (id: string) => get<OpenedNote>(route(id), { cache: "no-store" })
export const makeNote = (folder: string) => post<{ note: HumanNote }>("/api/human-notes", folder ? { folder } : {})
/** What a copy of an agents' note would be (contracts/gateway.md, "Copy of an agent note"). */
export interface CopyPreview {
  title: string
  folder: string
  /** Stands for what was seen, and is sent back as it is. */
  revision: string
  markdown: string
  apps?: OpenedNote["apps"]
  /** The addresses in `markdown` of the pictures the copy will hold. */
  pictures: string[]
  /** What will look different, in words. */
  differences: string[]
}
export const previewCopy = (fromNote: string) => post<CopyPreview>("/api/human-notes/preview", { fromNote })
export const copyAgentNote = (fromNote: string, revision: string) => post<{ note: HumanNote }>("/api/human-notes", { fromNote, revision })
/** A new note of the asker's own, with this one's content and files. */
export const copyNote = (id: string) => post<{ note: HumanNote }>(`${route(id)}/copy`)
export const setNoteAccess = (id: string, change: { locked?: boolean; openToCompany?: boolean }) => put<unknown>(`${route(id)}/access`, change)
export const moveNote = (id: string, folder: string) => patch<unknown>(route(id), { folder })
export const deleteNote = (id: string) => del<unknown>(route(id))
export const keepAppStart = (id: string, { app, path }: AppStart) => put<unknown>(`${route(id)}/app-starts`, { app, path })
export type ShareRole = "read" | "edit"
/** `hint` is sent where somebody else has the same name, and `alike` where the hint is the same too. */
export interface Sharee { id: string; name: string; hint?: string; alike?: true }
/** Who the note is shared with, and who else has an account. Told to its owner alone. */
export interface Sharing { people: Array<Sharee & { role: ShareRole }>; others: Sharee[] }

export const noteSharing = (id: string) => get<Sharing>(`${route(id)}/people`, { cache: "no-store" })
export const shareNote = (id: string, person: string, role: ShareRole) => put<unknown>(`${route(id)}/people/${encodeURIComponent(person)}`, { role })
export const unshareNote = (id: string, person: string) => del<unknown>(`${route(id)}/people/${encodeURIComponent(person)}`)
export const restoreNote = (id: string) => api.restoreHumanNote(id)
export const dismissUnplaced = (id: string, item: string) => del<unknown>(`${route(id)}/unplaced/${encodeURIComponent(item)}`)

export const fetchFile = (id: string, source: string) => authFetch(`${route(id)}/files/${encodeURIComponent(source)}`, { cache: "no-store" })

export function sendFile(id: string, file: Blob) {
  const form = new FormData()
  form.append("file", file, file instanceof File ? file.name : "file")
  return authFetch(`${route(id)}/files`, { method: "POST", body: form })
}

/** One entry of a note's history, as a page is told of it (contracts/gateway.md, "History"). */
export interface NoteChange {
  id: string
  /** A name. */
  by: string
  agent: boolean
  /** The reader made it. */
  you?: true
  /** The agent's chat, told only to somebody who may open it. */
  sessionId?: string
  startedAt: string
  endedAt: string | null
  kind: "edit" | "undo" | "restore" | "made"
  /** The ids of the blocks it altered, whether or not they are still there. */
  blocks: string[]
  /** Those of `blocks` that are no line of the note's. Absent for a change recorded before that was told. */
  things?: string[]
  undoneBy: string | null
  undoable: boolean
  version: string | null
  /** An edit that only took words or lines out. */
  removedOnly?: true
}

export interface Undone {
  changeId: string | null
  left: Array<{ block: string; what: "kept" | "gone" | "moved" | "setting" | "back" }>
  exact: boolean
}

export const noteChanges = (id: string) => get<{ changes: NoteChange[] }>(`${route(id)}/changes`, { cache: "no-store" })

/** An undo that cannot be done, with the version that is the way back instead, null where there is none. */
export interface NotUndone {
  error: string
  refused: "large" | "unrecorded"
  version: string | null
}

export async function undoChange(id: string, change: string): Promise<Undone | NotUndone> {
  const res = await authFetch(`${route(id)}/changes/${encodeURIComponent(change)}/undo`, { method: "POST" })
  const body = await res.json().catch(() => ({})) as Partial<NotUndone>
  if (res.ok || (res.status === 409 && (body.refused === "large" || body.refused === "unrecorded"))) return body as Undone | NotUndone
  throw new ApiError(res.status, body.error ?? `API error: ${res.status}`)
}
export const noteVersions = (id: string) => get<{ versions: Array<{ id: string; at: string }> }>(`${route(id)}/versions`, { cache: "no-store" })
/** A version as it was, read only (contracts/gateway.md, "History"). With no `markdown`, `problem` says why. */
export type NoteVersion = { id: string; at: string } & (
  /** `canvas`: its layout is not in the text. `omitted`: it holds a block the text cannot show. `apps`: as a note's. */
  | { title: string; markdown: string; canvas: boolean; omitted: boolean; apps?: OpenedNote["apps"] }
  | { markdown: null; problem: "unreadable" | "busy" | "spent" }
)

export const noteVersion = (id: string, version: string) => get<NoteVersion>(`${route(id)}/versions/${encodeURIComponent(version)}`, { cache: "no-store" })
export const restoreVersion = (id: string, version: string) => post<Undone>(`${route(id)}/versions/${encodeURIComponent(version)}/restore`)
export const stopAgent = (id: string, agent: string) => put<unknown>(`${route(id)}/stops/${encodeURIComponent(agent)}`, {})
export const letAgentBack = (id: string, agent: string) => del<unknown>(`${route(id)}/stops/${encodeURIComponent(agent)}`)
