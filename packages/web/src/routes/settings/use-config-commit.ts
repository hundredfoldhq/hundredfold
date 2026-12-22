import { useCallback, useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import type { PortalConfig, PortalPatch } from "@/lib/api-config"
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
}

interface PortalSave {
  patch: PortalPatch
  resolve: (portal: PortalConfig) => void
  reject: (err: Error) => void
}

interface CommitQueue {
  pending: Config | null
  /** Branding edits, each a patch of its own, in the order they were made. */
  portalSaves: PortalSave[]
  inFlight: boolean
  revision: string
  timer: ReturnType<typeof setTimeout> | null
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
 * Write what is queued, if there is anything and the wire is free. Runs again
 * when it settles: an edit made while a write was in flight holds the revision
 * the gateway has just superseded, so it goes out after it rather than beside it.
 * Branding saves share the wire for the same reason: they rewrite the same file.
 */
function drain(
  queue: CommitQueue,
  options: ConfigCommitOptions,
  setSaveState: (state: ConfigSaveState) => void,
): void {
  if (queue.inFlight) return

  const send = <T extends { revision: string }>(write: Promise<T>, onSaved: (result: T) => void, onFailed?: (err: Error) => void) => {
    queue.inFlight = true
    setSaveState({ phase: "saving" })
    write
      .then((result) => {
        queue.revision = result?.revision ?? ""
        setSaveState({ phase: "saved" })
        onSaved(result)
      })
      .catch((err) => {
        const failure = failureFor(err)
        if (failure.conflict) {
          // Sending the queued edit anyway is exactly the clobber being refused.
          queue.pending = null
          options.onConflict(failure.conflict)
        }
        setSaveState(failure.state)
        onFailed?.(err)
      })
      .finally(() => {
        queue.inFlight = false
        drain(queue, options, setSaveState)
      })
  }

  const portalSave = queue.portalSaves.shift()
  if (portalSave) {
    send(api.savePortal(portalSave.patch, queue.revision || undefined), ({ portal }) => portalSave.resolve(portal), portalSave.reject)
    return
  }

  const next = queue.pending
  if (next === null) return
  queue.pending = null

  const blocker = options.blocker(next)
  if (blocker) {
    setSaveState({ phase: "failed", message: blocker })
    return
  }
  send(api.updateConfig(next, queue.revision || undefined), options.onSaved)
}

/**
 * The revision the page has just read: what the next write is based on. Anything
 * still queued was built on the document that read replaced, so it is dropped with
 * it — sending it now would carry the fresh revision straight past the staleness
 * check and overwrite the very edit the reload went to fetch.
 */
function rebase(queue: CommitQueue, revision: string): void {
  if (queue.timer) clearTimeout(queue.timer)
  queue.timer = null
  queue.pending = null
  for (const { reject } of queue.portalSaves.splice(0)) reject(new Error("The config was reloaded before this was saved"))
  queue.revision = revision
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
  const queue = useRef<CommitQueue>({ pending: null, portalSaves: [], inFlight: false, revision: "", timer: null })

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

  /** Write a Branding edit now. Resolves with the portal block the file then holds; rejects when it was not written. */
  const savePortal = useCallback(
    (patch: PortalPatch) =>
      new Promise<PortalConfig>((resolve, reject) => {
        queue.current.portalSaves.push({ patch, resolve, reject })
        drain(queue.current, latest.current, setSaveState)
      }),
    [],
  )

  const adoptRevision = useCallback((next: string) => rebase(queue.current, next), [])

  // Leaving the page inside the debounce window would drop the edit silently, and
  // there is no longer a Save button whose idleness would have given it away.
  useEffect(
    () => () => {
      if (!queue.current.timer) return
      clearTimeout(queue.current.timer)
      flush()
    },
    [flush],
  )

  return { saveState, commit, savePortal, adoptRevision }
}
