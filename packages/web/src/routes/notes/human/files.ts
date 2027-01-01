// A note's pictures and files, for the editor: fetched from the gateway and sent to it, and held in memory only.
import type { BlobSource } from "@blocksuite/affine/sync"
import { fetchFile, sendFile } from "./api"

/** A picture that is on the internet, whose block names it by its address. */
export const fromInternet = (source: string): boolean => /^https?:/i.test(source)

/** One somebody else has just put in may be refused until the gateway has it on the note's list (T031). */
const AGAIN_AFTER_MS = [1000, 3000, 8000, 20_000]

export interface NoteFiles extends BlobSource {
  /** Files put in here that the gateway has not got. */
  readonly waiting: number
  /** Sends what is waiting again. */
  retry(): void
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What of a file is still here and not there. */
interface Held {
  held: Map<string, Blob>
  unsent: Set<string>
  sending: Set<string>
}

/** Says why the gateway has not got it, or nothing once it has. */
const problem = (answer: Response | null): string | undefined =>
  answer?.ok ? undefined : answer?.status === 413 ? "A file may be 25 MB at most." : "A file was not saved."

async function send(noteId: string, { held, unsent, sending }: Held, key: string, changed: (failed?: string) => void): Promise<void> {
  if (sending.has(key)) return
  sending.add(key)
  const answer = await sendFile(noteId, held.get(key)!).catch(() => null)
  sending.delete(key)
  // Refused for what it is, so that sending it again would not help.
  if (answer && (answer.ok || [400, 404, 413].includes(answer.status))) unsent.delete(key)
  changed(problem(answer))
}

async function fetched(noteId: string, key: string): Promise<Blob | null> {
  for (const after of [0, ...AGAIN_AFTER_MS]) {
    await wait(after)
    const answer = await fetchFile(noteId, key).catch(() => null)
    if (answer?.ok) return answer.blob()
    if (answer && answer.status !== 404) return null
  }
  return null
}

export function noteFiles(noteId: string, changed: (failed?: string) => void): NoteFiles {
  const files: Held = { held: new Map(), unsent: new Set(), sending: new Set() }
  const { held, unsent } = files
  const upload = (key: string) => void send(noteId, files, key, changed)

  return {
    name: "gateway",
    readonly: false,
    get waiting() {
      return unsent.size
    },
    async get(key) {
      const here = held.get(key)
      if (here) return here
      // Never fetched for the editor: it is shown when clicked, and asked for by the picture itself (FR-020).
      if (fromInternet(key)) return null
      const blob = await fetched(noteId, key)
      if (blob) held.set(key, blob)
      return blob
    },
    async set(key, value) {
      held.set(key, value)
      unsent.add(key)
      changed()
      upload(key)
      return key
    },
    async delete() {},
    async list() {
      return [...held.keys()]
    },
    retry: () => unsent.forEach(upload),
  }
}
