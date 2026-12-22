import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { api } from "@/lib/api"
import type { Config } from "./config-shape"

/**
 * How long an edit waits before it is written. One value for the whole page: a
 * field with a delay of its own would race the field beside it to the same
 * document, and there is no Save button left to reconcile the two.
 */
export const CONFIG_COMMIT_DEBOUNCE_MS = 600

export type ConfigSaveState =
  | { phase: "idle" }
  | { phase: "saving" }
  | { phase: "saved" }
  | { phase: "failed"; message: string }

export interface ConfigCommitOptions {
  /** Why this document cannot be saved yet, or null — asked before the wire. */
  blocker: (config: Config) => string | null
  onSaved: () => void
  onConflict: (conflict: { message: string; remedy?: string }) => void
  /** A section was written through its own route: `merge` brings a document up to date with it. */
  onSectionWritten?: (merge: (config: Config) => Config) => void
}

interface CommitQueue {
  pending: Config | null
  inFlight: boolean
  revision: string
  timer: ReturnType<typeof setTimeout> | null
  /** The PUT on the wire, settled either way. */
  sent: Promise<void>
}

/** What a refused write means for the status, and whether it also needs a notice. */
function failureFor(err: { code?: string; message: string; remedy?: string }) {
  // A conflict is not a failed save, it is a save that has not happened yet: it
  // gets its own notice with the way out, and deliberately no retry.
  if (err?.code === "CONFIG_CONFLICT") {
    return {
      // The notice already carries the gateway's sentence and the Reload that
      // resolves it, so repeating it here would only say the same thing twice.
      state: { phase: "failed", message: "Not saved — reload to continue" } as const,
      conflict: { message: err.message, remedy: err.remedy },
    }
  }
  return { state: { phase: "failed", message: `Failed to save: ${err.message}` } as const }
}

/**
 * Write the queued document, if there is one and the wire is free. Runs again
 * when it settles: an edit made while that PUT was in flight holds the revision
 * the gateway has just superseded, so it goes out after it rather than beside it.
 */
function drain(
  queue: CommitQueue,
  options: ConfigCommitOptions,
  setSaveState: (state: ConfigSaveState) => void,
): void {
  const next = queue.pending
  if (next === null || queue.inFlight) return
  queue.pending = null

  const blocker = options.blocker(next)
  if (blocker) {
    setSaveState({ phase: "failed", message: blocker })
    return
  }

  queue.inFlight = true
  setSaveState({ phase: "saving" })
  queue.sent = api
    .updateConfig(next, queue.revision || undefined)
    .then((result) => {
      queue.revision = result?.revision ?? ""
      setSaveState({ phase: "saved" })
      options.onSaved()
    })
    .catch((err) => {
      const failure = failureFor(err)
      if (failure.conflict) {
        // Sending the queued edit anyway is exactly the clobber being refused.
        queue.pending = null
        options.onConflict(failure.conflict)
      }
      setSaveState(failure.state)
    })
    .finally(() => {
      queue.inFlight = false
      drain(queue, options, setSaveState)
    })
}

type Loaded = Awaited<ReturnType<typeof api.getConfig>> | null

const readConfig = (): Promise<Loaded> => api.getConfig().catch(() => null)

/** Whether two reads differ in nothing but `section`: anything else changed is somebody else's edit. */
function onlyChanged(section: string, before: NonNullable<Loaded>, after: NonNullable<Loaded>): boolean {
  const rest = ({ config }: NonNullable<Loaded>) => JSON.stringify({ ...config, [section]: undefined })
  return rest(before) === rest(after)
}

interface BesideWrite<T> {
  section: string
  write: () => Promise<T>
  onWritten: (merge: (config: Config) => Config) => void
  flush: () => void
}

/**
 * Runs a write that changes one section of the same file through a route of its own (an app's switch or settings), and
 * takes that section as the write left it, so the page's next edit is not refused for the page's own doing. Edits made
 * meanwhile wait and keep. If the file was not the one this page knows, or anything else in it changed meanwhile, nothing
 * is taken, and the next edit is refused as it should be.
 */
async function writeBeside<T>(queue: CommitQueue, { section, write, onWritten, flush }: BesideWrite<T>): Promise<T> {
  while (queue.inFlight) await queue.sent
  queue.inFlight = true
  let done = () => {}
  queue.sent = new Promise((resolve) => (done = resolve))
  const before = await readConfig()
  try {
    return await write()
  } finally {
    // Read after a failure too: the answer may have been lost, and the write not.
    const after = await readConfig()
    if (before && after && before.revision === queue.revision && onlyChanged(section, before, after)) {
      const merge = (config: Config): Config => ({ ...config, [section]: (after.config as Record<string, unknown>)[section] })
      queue.revision = after.revision
      if (queue.pending) queue.pending = merge(queue.pending)
      onWritten(merge)
    }
    queue.inFlight = false
    done()
    // An edit whose wait ended meanwhile goes out now; one still waiting has its timer.
    if (!queue.timer) flush()
  }
}

/** Leaving the page inside the debounce window would drop the edit silently, and
 *  there is no longer a Save button whose idleness would have given it away. */
function useFlushOnLeave(queue: RefObject<CommitQueue>, flush: () => void): void {
  useEffect(
    () => () => {
      if (!queue.current.timer) return
      clearTimeout(queue.current.timer)
      flush()
    },
    [queue, flush],
  )
}

/**
 * The Settings page's write path. Every edit schedules one debounced PUT of the
 * whole document carrying the revision the last read or write left behind, so a
 * hand edit made under an open page is still refused rather than overwritten.
 */
export function useConfigCommit(options: ConfigCommitOptions) {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  const [saveState, setSaveState] = useState<ConfigSaveState>({ phase: "idle" })
  const queue = useRef<CommitQueue>({ pending: null, inFlight: false, revision: "", timer: null, sent: Promise.resolve() })

  const flush = useCallback(() => {
    queue.current.timer = null
    drain(queue.current, latest.current, setSaveState)
  }, [])

  const commit = useCallback(
    (next: Config) => {
      queue.current.pending = next
      if (queue.current.timer) clearTimeout(queue.current.timer)
      queue.current.timer = setTimeout(flush, CONFIG_COMMIT_DEBOUNCE_MS)
    },
    [flush],
  )

  /**
   * The revision the page has just read: what the next write is based on. Anything
   * still queued was built on the document that read replaced, so it is dropped with
   * it — sending it now would carry the fresh revision straight past the staleness
   * check and overwrite the very edit the reload went to fetch.
   */
  const adoptRevision = useCallback((next: string) => {
    if (queue.current.timer) clearTimeout(queue.current.timer)
    queue.current.timer = null
    queue.current.pending = null
    queue.current.revision = next
  }, [])

  /** {@link writeBeside} for this page. */
  const aroundWrite = useCallback(<T,>(section: string, write: () => Promise<T>): Promise<T> =>
    writeBeside(queue.current, { section, write, onWritten: (merge) => latest.current.onSectionWritten?.(merge), flush }), [flush])

  useFlushOnLeave(queue, flush)

  return { saveState, commit, adoptRevision, aroundWrite }
}
