import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import { api } from "@/lib/api"
import type { PortalConfig, PortalPatch } from "@/lib/api-config"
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
  /** A section was written through its own route: `merge` brings a document up to date with it. */
  onSectionWritten?: (merge: (config: Config) => Config) => void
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
  /** The write on the wire, or null when it is free. */
  sending: Promise<void> | null
  /** An edit to the document did not land, so config.yaml is behind what the page shows. */
  documentUnsaved: boolean
  /** What failed while other writes were still queued, by subject, so that a later "Saved" does not hide it. */
  failures: Map<string, ConfigSaveState>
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

type SetSaveState = (state: ConfigSaveState) => void

interface Write<T extends { revision: string }> {
  /** What it saves: the portal keys, or the document. A failure to save one stands until that one is saved. */
  subjects: string[]
  request: Promise<T>
  onSaved: (result: T) => void
  onFailed?: (err: Error) => void
}

function send<T extends { revision: string }>(
  { subjects, request, onSaved, onFailed }: Write<T>,
  queue: CommitQueue,
  options: ConfigCommitOptions,
  setSaveState: SetSaveState,
): void {
  setSaveState({ phase: "saving" })
  const isDocument = subjects.includes("document")
  queue.sending = request
    .then((result) => {
      if (isDocument) queue.documentUnsaved = false
      queue.revision = result?.revision ?? ""
      for (const subject of subjects) queue.failures.delete(subject)
      setSaveState([...queue.failures.values()].at(-1) ?? { phase: "saved" })
      onSaved(result)
    })
    .catch((err) => {
      const failure = failureFor(err)
      // A conflict on any write drops the queued document with it.
      if (isDocument || failure.conflict) queue.documentUnsaved = true
      if (failure.conflict) {
        // Sending the queued edit anyway is exactly the clobber being refused.
        queue.pending = null
        options.onConflict(failure.conflict)
      }
      for (const subject of subjects) queue.failures.set(subject, failure.state)
      // A conflict on a Branding save drops the queued document too, which then has a failure of its own.
      if (queue.documentUnsaved && !queue.failures.has("document")) queue.failures.set("document", failure.state)
      setSaveState(failure.state)
      onFailed?.(err)
    })
    .finally(() => {
      queue.sending = null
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
  /** Sends what is queued. */
  resume: () => void
}

/**
 * Runs a write that changes one section of the same file through a route of its own (an app's switch or settings), and
 * takes that section as the write left it, so the page's next edit is not refused for the page's own doing. Edits made
 * meanwhile wait and keep. If the file was not the one this page knows, or anything else in it changed meanwhile, nothing
 * is taken, and the next edit is refused as it should be.
 */
async function writeBeside<T>(queue: CommitQueue, { section, write, onWritten, resume }: BesideWrite<T>): Promise<T> {
  while (queue.sending) await queue.sending
  let done = () => {}
  queue.sending = new Promise((resolve) => (done = resolve))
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
    queue.sending = null
    done()
    // A Branding save, or an edit whose wait ended meanwhile, goes out now; an edit still waiting has its timer.
    if (!queue.timer || queue.portalSaves.length > 0) resume()
  }
}

/**
 * Write what is queued, if there is anything and the wire is free. Runs again
 * when it settles: an edit made while a write was in flight holds the revision
 * the gateway has just superseded, so it goes out after it rather than beside it.
 * Branding saves share the wire for the same reason: they rewrite the same file.
 */
function drain(queue: CommitQueue, options: ConfigCommitOptions, setSaveState: SetSaveState): void {
  if (queue.sending) return
  const revision = queue.revision || undefined

  const portalSave = queue.portalSaves.shift()
  if (portalSave) {
    const { patch, resolve, reject } = portalSave
    const request = api.savePortal(patch, revision)
    send({ subjects: Object.keys(patch), request, onSaved: ({ portal }) => resolve(portal), onFailed: reject }, queue, options, setSaveState)
    return
  }

  const next = queue.pending
  if (next === null) return
  queue.pending = null

  const blocker = options.blocker(next)
  if (blocker) {
    queue.documentUnsaved = true
    const refused = { phase: "failed", message: blocker } as const
    queue.failures.set("document", refused)
    setSaveState(refused)
    return
  }
  const { document, written } = options.outgoing(next)
  const onSaved = () => {
    written()
    options.onSaved()
  }
  send({ subjects: ["document"], request: api.updateConfig(document, revision), onSaved }, queue, options, setSaveState)
}

/**
 * Drain for a new edit. With the wire idle, what failed before it has had its time on screen, except a
 * document that never landed: a Branding save going through afterwards does not save it.
 */
function drainForEdit(queue: CommitQueue, options: ConfigCommitOptions, setSaveState: SetSaveState): void {
  if (!queue.sending) {
    const unsaved = queue.documentUnsaved ? queue.failures.get("document") : undefined
    queue.failures.clear()
    if (unsaved) queue.failures.set("document", unsaved)
  }
  drain(queue, options, setSaveState)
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
  queue.documentUnsaved = false
  for (const { reject } of queue.portalSaves.splice(0)) reject(new Error("The config was reloaded before this was saved"))
  queue.revision = revision
}

/** Send what is queued now and wait for the wire: true once config.yaml holds the last edit. */
async function settled(queue: CommitQueue, flush: () => void): Promise<boolean> {
  if (queue.timer) {
    clearTimeout(queue.timer)
    flush()
  }
  // One write can be followed by the edit made while it was out.
  while (queue.sending) await queue.sending
  return !queue.documentUnsaved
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
 * The Settings page's write path. An edit schedules one debounced PUT of the whole
 * document, less its portal block; a Branding edit is a POST of its own, sent at once.
 * Each carries the revision the last read or write left behind, so a hand edit made
 * under an open page is still refused rather than overwritten.
 */
export function useConfigCommit(options: ConfigCommitOptions) {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  const [saveState, setSaveState] = useState<ConfigSaveState>({ phase: "idle" })
  const queue = useRef<CommitQueue>({ pending: null, portalSaves: [], sending: null, documentUnsaved: false, failures: new Map(), revision: "", timer: null })

  const flush = useCallback(() => {
    queue.current.timer = null
    drainForEdit(queue.current, latest.current, setSaveState)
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
        drainForEdit(queue.current, latest.current, setSaveState)
      }),
    [],
  )

  const adoptRevision = useCallback((next: string) => rebase(queue.current, next), [])

  /** {@link writeBeside} for this page. */
  const aroundWrite = useCallback(<T,>(section: string, write: () => Promise<T>): Promise<T> =>
    writeBeside(queue.current, {
      section,
      write,
      onWritten: (merge) => latest.current.onSectionWritten?.(merge),
      resume: () => drain(queue.current, latest.current, setSaveState),
    }), [])

  const settle = useCallback(() => settled(queue.current, flush), [flush])
  useFlushOnLeave(queue, flush)

  return { saveState, commit, savePortal, adoptRevision, settle, aroundWrite }
}
