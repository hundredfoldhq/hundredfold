import { useCallback, useEffect, useSyncExternalStore } from "react"
import { authFetch, isMemberSession } from "@/lib/auth"

/**
 * Which file paths would actually open, so a chat links only those. A path is
 * judged where the session that named it runs; the gateway is asked about many
 * at once (`GET …/files/probe`) and never sends contents.
 */

/** How long a "yes" stands before a newly shown link asks again. */
const REACHABLE_TTL_MS = 60_000
/** A "no" goes stale quickly, since agents name a file just before they write it.
 *  While one is on screen it is asked again after this long, then twice as long
 *  each time, up to the ceiling; returning to the page asks at once. */
const UNREACHABLE_TTL_MS = 2_000
const MAX_RETRY_MS = 5 * 60_000
/** Retries falling due this close together go out in one request. */
const RETRY_SLACK_MS = 500
/** Links that appear together, across renders, share one request. */
const COLLECT_MS = 20
/** The gateway's own cap on paths per probe, and a query short enough for any proxy. */
const MAX_PATHS = 50
const MAX_QUERY_LENGTH = 6_000

interface Entry {
  path: string
  sessionId: string | null
  reachable: boolean
  answeredAt: number | null
  /** Links on screen that want this path. */
  watchers: number
  asking: boolean
  /** Questions in a row that did not end in a yes. */
  misses: number
  retryAt: number | null
}

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
let queue: Entry[] = []
let retryTimer: ReturnType<typeof setTimeout> | undefined

function keyOf(path: string, sessionId: string | null): string {
  return `${sessionId ?? ""}\n${path}`
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function isFresh(entry: Entry): boolean {
  if (entry.answeredAt === null) return false
  return Date.now() - entry.answeredAt < (entry.reachable ? REACHABLE_TTL_MS : UNREACHABLE_TTL_MS)
}

function probeUrl(sessionId: string | null, query: string): string {
  return sessionId ? `/api/sessions/${encodeURIComponent(sessionId)}/files/probe?${query}` : `/api/files/probe?${query}`
}

/** What one request learned, or null when the gateway could not say. */
async function fetchVerdict(sessionId: string | null, query: string): Promise<((path: string) => boolean) | null> {
  try {
    const res = await authFetch(probeUrl(sessionId, query))
    // A gateway older than this dashboard has no probe: link as it always did.
    if (res.status === 404) return () => true
    if (!res.ok) return null
    const body = (await res.json()) as { reachable?: Record<string, unknown> }
    return (path) => body.reachable?.[path] === true
  } catch {
    return null
  }
}

/** A question that could not be answered leaves what was known as it was. */
function record(entry: Entry, reachable: boolean | null): void {
  entry.asking = false
  if (reachable !== null) {
    entry.reachable = reachable
    entry.answeredAt = Date.now()
  }
  if (reachable) {
    entry.misses = 0
    entry.retryAt = null
    return
  }
  entry.retryAt = Date.now() + Math.min(UNREACHABLE_TTL_MS * 2 ** entry.misses, MAX_RETRY_MS)
  entry.misses += 1
}

async function ask(sessionId: string | null, batch: Entry[], query: string): Promise<void> {
  const verdict = await fetchVerdict(sessionId, query)
  for (const entry of batch) record(entry, verdict ? verdict(entry.path) : null)
  for (const listener of listeners) listener()
  armRetry()
}

/** One session's paths, cut into requests the gateway will take. */
function askInBatches(sessionId: string | null, wanted: Entry[]): void {
  let batch: Entry[] = []
  let params: string[] = []
  let length = 0
  const send = () => {
    if (batch.length) void ask(sessionId, batch, params.join("&"))
    batch = []
    params = []
    length = 0
  }
  for (const entry of wanted) {
    const param = `path=${encodeURIComponent(entry.path)}`
    if (batch.length === MAX_PATHS || length + param.length > MAX_QUERY_LENGTH) send()
    batch.push(entry)
    params.push(param)
    length += param.length + 1
  }
  send()
}

function flush(): void {
  const bySession = new Map<string | null, Entry[]>()
  for (const entry of queue) {
    const wanted = bySession.get(entry.sessionId)
    if (wanted) wanted.push(entry)
    else bySession.set(entry.sessionId, [entry])
  }
  queue = []
  for (const [sessionId, wanted] of bySession) askInBatches(sessionId, wanted)
}

function enqueue(entry: Entry): void {
  if (entry.asking) return
  entry.asking = true
  entry.retryAt = null
  if (queue.length === 0) setTimeout(flush, COLLECT_MS)
  queue.push(entry)
}

/** Entries still on screen that are owed another question. */
function awaitingRetry(): (Entry & { retryAt: number })[] {
  return [...entries.values()].filter((entry): entry is Entry & { retryAt: number } => entry.watchers > 0 && entry.retryAt !== null)
}

function armRetry(): void {
  clearTimeout(retryTimer)
  const due = awaitingRetry().map((entry) => entry.retryAt)
  if (due.length) retryTimer = setTimeout(retryDue, Math.max(0, Math.min(...due) - Date.now()))
}

function retryDue(): void {
  // Nobody is looking at a hidden page; coming back to it asks.
  if (document.visibilityState === "hidden") return
  const horizon = Date.now() + RETRY_SLACK_MS
  for (const entry of awaitingRetry()) if (entry.retryAt <= horizon) enqueue(entry)
  armRetry()
}

/** The page is in front of someone again, or back online: ask without waiting. */
function retryNow(): void {
  if (document.visibilityState === "hidden") return
  for (const entry of awaitingRetry()) if (!isFresh(entry)) enqueue(entry)
  armRetry()
}

if (typeof window !== "undefined") {
  window.addEventListener("focus", retryNow)
  window.addEventListener("online", retryNow)
  document.addEventListener("visibilitychange", retryNow)
}

function entryFor(path: string, sessionId: string | null): Entry {
  const key = keyOf(path, sessionId)
  let entry = entries.get(key)
  if (!entry) {
    entry = { path, sessionId, reachable: false, answeredAt: null, watchers: 0, asking: false, misses: 0, retryAt: null }
    entries.set(key, entry)
  }
  return entry
}

/** A link for `path` is on screen; the returned function says it has gone. */
function watch(path: string, sessionId: string | null): (() => void) | undefined {
  // A lone surrogate cannot be put in a URL, so it cannot be opened either.
  try {
    encodeURIComponent(path)
  } catch {
    return undefined
  }
  const entry = entryFor(path, sessionId)
  entry.watchers += 1
  if (!isFresh(entry)) enqueue(entry)
  else armRetry()
  return () => {
    entry.watchers -= 1
  }
}

/**
 * Whether `path`, as `sessionId` named it, opens. False until the gateway says
 * so. A null path asks nothing. Members have no file reads, so for them never.
 */
export function useFileReachable(path: string | null, sessionId: string | null): boolean {
  const asked = path !== null && !isMemberSession() ? path : null
  const snapshot = useCallback(
    () => asked !== null && entries.get(keyOf(asked, sessionId))?.reachable === true,
    [asked, sessionId],
  )
  useEffect(() => (asked === null ? undefined : watch(asked, sessionId)), [asked, sessionId])
  return useSyncExternalStore(subscribe, snapshot)
}

/** Forget every answer and pending question (tests). */
export function resetFileReachability(): void {
  clearTimeout(retryTimer)
  entries.clear()
  queue = []
}
