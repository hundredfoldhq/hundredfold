// The routes a person's note page asks (specs/025-notes-canvas/contracts/gateway.md, "Human notes"). Nothing here is
// kept outside the page's memory (FR-032).
import { api, del, get, post } from "@/lib/api"
import { authFetch } from "@/lib/auth"
import type { HumanNote } from "../types"

export interface OpenedNote {
  note: HumanNote & { deletedAt?: string | null }
  /** The text for the first draw, or null with why there is none. */
  markdown: string | null
  problem?: string
}

const route = (id: string) => `/api/human-notes/${encodeURIComponent(id)}`

/** `no-store`: the browser's own cache is storage too. */
export const openNote = (id: string) => get<OpenedNote>(route(id), { cache: "no-store" })
export const makeNote = (folder: string) => post<{ note: HumanNote }>("/api/human-notes", folder ? { folder } : {})
/** A new note of the asker's own, with this one's content and files. */
export const copyNote = (id: string) => post<{ note: HumanNote }>(`${route(id)}/copy`)
export const restoreNote = (id: string) => api.restoreHumanNote(id)
export const dismissUnplaced = (id: string, item: string) => del<unknown>(`${route(id)}/unplaced/${encodeURIComponent(item)}`)

export const fetchFile = (id: string, source: string) => authFetch(`${route(id)}/files/${encodeURIComponent(source)}`, { cache: "no-store" })

export function sendFile(id: string, file: Blob) {
  const form = new FormData()
  form.append("file", file, file instanceof File ? file.name : "file")
  return authFetch(`${route(id)}/files`, { method: "POST", body: form })
}
