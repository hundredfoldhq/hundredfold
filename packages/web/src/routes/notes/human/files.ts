// A note's pictures and files, for the editor: fetched from the gateway and sent to it, and held in memory only.
import type { BlobSource } from "@blocksuite/affine/sync"
import { fetchFile, sendFile } from "./api"

/** A picture that is on the internet, whose block names it by its address. */
export const fromInternet = (source: string): boolean => /^https?:/i.test(source)

/** One somebody else has just put in may be refused until the gateway has it on the note's list (T031). */
const AGAIN_AFTER_MS = [1000, 3000, 8000, 20_000]

export interface NoteFiles extends BlobSource {
  /** Files put in here that the gateway has not got, and may yet take. */
  readonly waiting: number
  /** Sends what is waiting again. */
  retry(): void
  /** The person has read what was said about a file. */
  dismiss(): void
  stop(): void
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What of a file is still here and not there. */
interface Held {
  held: Map<string, Blob>
  unsent: Set<string>
  sending: Set<string>
  /** By file, why the gateway has not got it. */
  problems: Map<string, string>
}

/** How long after a failure that may pass a file is sent again, doubling up to the second. */
const RETRY_MS = 5000
const RETRY_MOST_MS = 60_000

/** An answer that sending the same again would not change. Signing in, a slow line and too many requests do pass. */
const forGood = (status: number): boolean => status >= 400 && status < 500 && ![401, 408, 429].includes(status)

const problem = (status: number | undefined): string => (status === 413 ? "A file may be 25 MB at most." : "A file was not saved.")

/** True where it is worth sending again later. */
async function send(noteId: string, { held, unsent, sending, problems }: Held, key: string, changed: () => void): Promise<boolean> {
  if (sending.has(key)) return false
  sending.add(key)
  const answer = await sendFile(noteId, held.get(key)!).catch(() => null)
  sending.delete(key)
  const over = !!answer && (answer.ok || forGood(answer.status))
  if (over) unsent.delete(key)
  if (answer?.ok) problems.delete(key)
  else problems.set(key, problem(answer?.status))
  changed()
  return !over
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

async function read(noteId: string, held: Map<string, Blob>, key: string): Promise<Blob | null> {
  const here = held.get(key)
  if (here) return here
  // Never fetched for the editor: it is shown when clicked, and asked for by the picture itself (FR-020).
  if (fromInternet(key)) return null
  const blob = await fetched(noteId, key)
  if (blob) held.set(key, blob)
  return blob
}

/** `changed` is told what is wrong with the files now, if anything is. */
export function noteFiles(noteId: string, changed: (failed?: string) => void): NoteFiles {
  const files: Held = { held: new Map(), unsent: new Set(), sending: new Set(), problems: new Map() }
  const { held, unsent, problems } = files
  const tell = () => changed(problems.values().next().value)
  let later: ReturnType<typeof setTimeout> | undefined
  let after = RETRY_MS
  const upload = async (key: string) => {
    const again = await send(noteId, files, key, tell)
    // One that arrived says the way is open, so the next failure is tried soon.
    if (!unsent.has(key) && !problems.has(key)) after = RETRY_MS
    if (!again) return
    later ??= setTimeout(retry, after)
    after = Math.min(after * 2, RETRY_MOST_MS)
  }
  function retry(): void {
    clearTimeout(later)
    later = undefined
    unsent.forEach((key) => void upload(key))
  }

  return {
    name: "gateway",
    readonly: false,
    get waiting() {
      return unsent.size
    },
    get: (key) => read(noteId, held, key),
    async set(key, value) {
      held.set(key, value)
      unsent.add(key)
      tell()
      void upload(key)
      return key
    },
    async delete() {},
    async list() {
      return [...held.keys()]
    },
    retry,
    dismiss() {
      problems.clear()
      tell()
    },
    stop: () => clearTimeout(later),
  }
}
