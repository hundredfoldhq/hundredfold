import { useCallback, useEffect, useSyncExternalStore } from "react"
import { authFetch, isMemberSession } from "@/lib/auth"

/**
 * Which file paths would actually open, so a chat links only those. A path is
 * judged where the session that named it runs; the gateway is asked about many
 * at once (`GET …/files/probe`) and never sends contents.
 */

/** How long an answer stands before a newly shown link asks again. A "no" goes
 *  stale quickly: agents name a file just before they write it. */
const REACHABLE_TTL_MS = 60_000
const UNREACHABLE_TTL_MS = 2_000
/** Links that appear together, across renders, share one request. */
const COLLECT_MS = 20
/** The gateway's own cap on paths per probe, and a query short enough for any proxy. */
const MAX_PATHS = 50
const MAX_QUERY_LENGTH = 6_000

interface Answer {
  reachable: boolean
  at: number
}

interface Wanted {
  path: string
  sessionId: string | null
}

const answers = new Map<string, Answer>()
const listeners = new Set<() => void>()
const asking = new Set<string>()
let queue: Wanted[] = []

function keyOf({ path, sessionId }: Wanted): string {
  return `${sessionId ?? ""}\n${path}`
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function isFresh(answer: Answer | undefined): boolean {
  if (!answer) return false
  return Date.now() - answer.at < (answer.reachable ? REACHABLE_TTL_MS : UNREACHABLE_TTL_MS)
}

function probeUrl(sessionId: string | null, query: string): string {
  return sessionId ? `/api/sessions/${encodeURIComponent(sessionId)}/files/probe?${query}` : `/api/files/probe?${query}`
}

/** Settle every path of one request; anything short of an explicit yes is a no. */
async function ask(sessionId: string | null, paths: string[], query: string): Promise<void> {
  let reachable: (path: string) => boolean = () => false
  try {
    const res = await authFetch(probeUrl(sessionId, query))
    if (res.ok) {
      const body = (await res.json()) as { reachable?: Record<string, unknown> }
      reachable = (path) => body.reachable?.[path] === true
    } else if (res.status === 404) {
      // A gateway older than this dashboard has no probe: link as it always did.
      reachable = () => true
    }
  } catch {
    // Offline or unreadable: not known to open, so not linked; asked again later.
  }
  const at = Date.now()
  for (const path of paths) {
    const key = keyOf({ path, sessionId })
    asking.delete(key)
    answers.set(key, { reachable: reachable(path), at })
  }
  for (const listener of listeners) listener()
}

/** One session's paths, cut into requests the gateway will take. */
function askInBatches(sessionId: string | null, paths: string[]): void {
  let batch: string[] = []
  let params: string[] = []
  let length = 0
  const send = () => {
    if (batch.length) void ask(sessionId, batch, params.join("&"))
    batch = []
    params = []
    length = 0
  }
  for (const path of paths) {
    const param = `path=${encodeURIComponent(path)}`
    if (batch.length === MAX_PATHS || length + param.length > MAX_QUERY_LENGTH) send()
    batch.push(path)
    params.push(param)
    length += param.length + 1
  }
  send()
}

function flush(): void {
  const bySession = new Map<string | null, string[]>()
  for (const { path, sessionId } of queue) {
    const paths = bySession.get(sessionId)
    if (paths) paths.push(path)
    else bySession.set(sessionId, [path])
  }
  queue = []
  for (const [sessionId, paths] of bySession) askInBatches(sessionId, paths)
}

function want(wanted: Wanted): void {
  const key = keyOf(wanted)
  if (asking.has(key) || isFresh(answers.get(key))) return
  // A lone surrogate cannot be put in a URL, so it cannot be opened either.
  try {
    encodeURIComponent(wanted.path)
  } catch {
    return
  }
  asking.add(key)
  if (queue.length === 0) setTimeout(flush, COLLECT_MS)
  queue.push(wanted)
}

/**
 * Whether `path`, as `sessionId` named it, opens. False until the gateway says
 * so. A null path asks nothing. Members have no file reads, so for them never.
 */
export function useFileReachable(path: string | null, sessionId: string | null): boolean {
  const asked = path !== null && !isMemberSession() ? path : null
  const snapshot = useCallback(
    () => asked !== null && answers.get(keyOf({ path: asked, sessionId }))?.reachable === true,
    [asked, sessionId],
  )
  useEffect(() => {
    if (asked !== null) want({ path: asked, sessionId })
  }, [asked, sessionId])
  return useSyncExternalStore(subscribe, snapshot)
}

/** Forget every answer and pending question (tests). */
export function resetFileReachability(): void {
  answers.clear()
  asking.clear()
  queue = []
}
