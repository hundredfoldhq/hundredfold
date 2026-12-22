import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { api } from "@/lib/api"
import type { Config } from "./config-shape"
import type { Outgoing } from "./use-instance-identity"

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
  /** `instanceId` names the connector instance a refusal is about. */
  | { phase: "failed"; message: string; instanceId?: string }

export interface ConfigCommitOptions {
  /** Why this document cannot be saved yet, or null — asked before the wire. */
  blocker: (config: Config) => string | null
  /** The document as it is sent, asked for when it is its turn to go. */
  outgoing: (config: Config) => Outgoing
  onSaved: () => void
  onConflict: (conflict: { message: string; remedy?: string }) => void
}

interface CommitQueue {
  pending: Config | null
  /** The write on the wire, or null when it is free. */
  sending: Promise<void> | null
  /** The last write did not land, so config.yaml is behind what the page shows. */
  failed: boolean
  revision: string
  timer: ReturnType<typeof setTimeout> | null
}

/** What a refused write means for the status, and whether it also needs a notice. */
function failureFor(err: { code?: string; message: string; remedy?: string; instanceId?: string }) {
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
  // A refusal that names an instance is a whole sentence already, and is shown beside its field too.
  if (err.instanceId !== undefined) return { state: { phase: "failed", message: err.message, instanceId: err.instanceId } as const }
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
  if (next === null || queue.sending) return
  queue.pending = null

  const blocker = options.blocker(next)
  if (blocker) {
    queue.failed = true
    setSaveState({ phase: "failed", message: blocker })
    return
  }

  setSaveState({ phase: "saving" })
  const { document, written } = options.outgoing(next)
  queue.sending = api
    .updateConfig(document, queue.revision || undefined)
    .then((result) => {
      written()
      queue.failed = false
      queue.revision = result?.revision ?? ""
      setSaveState({ phase: "saved" })
      options.onSaved()
    })
    .catch((err) => {
      const failure = failureFor(err)
      queue.failed = true
      if (failure.conflict) {
        // Sending the queued edit anyway is exactly the clobber being refused.
        queue.pending = null
        options.onConflict(failure.conflict)
      }
      setSaveState(failure.state)
    })
    .finally(() => {
      queue.sending = null
      drain(queue, options, setSaveState)
    })
}

/** Send what is queued now and wait for the wire: true once config.yaml holds the last edit. */
async function settled(queue: CommitQueue, flush: () => void): Promise<boolean> {
  if (queue.timer) {
    clearTimeout(queue.timer)
    flush()
  }
  // One write can be followed by the edit made while it was out.
  while (queue.sending) await queue.sending
  return !queue.failed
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
  const queue = useRef<CommitQueue>({ pending: null, sending: null, failed: false, revision: "", timer: null })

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
    queue.current.failed = false
    queue.current.revision = next
  }, [])

  const settle = useCallback(() => settled(queue.current, flush), [flush])

  useFlushOnLeave(queue, flush)

  return { saveState, commit, adoptRevision, settle }
}
