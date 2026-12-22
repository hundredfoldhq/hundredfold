import { authFetch } from "@/lib/auth"

/* Reads `GET /api/logs/stream` for as long as it is wanted. The gateway ends each stream after a minute, and a
 * connection can drop at any time: either way the next request carries the cursor of the last lines received,
 * so nothing is repeated and nothing written in between is missed. */

const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 10_000
/** A stream says something at least every 10 seconds, so silence this long means the connection is gone. */
export const SILENCE_MS = 25_000

export type LogStreamState = "live" | "reconnecting" | "stopped"

export interface LogFollower {
  onLines: (lines: string[]) => void
  onState: (state: LogStreamState) => void
  /** The gateway refused the stream; it is not asked again. */
  onRefused: (message: string) => void
}

interface LogEvent {
  lines: string[]
  cursor: string | null
}

type Ending = { kind: "ended" } | { kind: "lost" } | { kind: "refused"; message: string }

async function readEvents(body: ReadableStream<Uint8Array>, onBytes: () => void, onEvent: (event: LogEvent) => void): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    onBytes()
    const blocks = (pending + decoder.decode(value, { stream: true })).split("\n\n")
    pending = blocks.pop() ?? ""
    for (const block of blocks) {
      if (block.startsWith("data: ")) onEvent(JSON.parse(block.slice(6)) as LogEvent)
    }
  }
}

function refusal(status: number): string | null {
  if (status === 404) return "This gateway can't stream logs yet. Update it to follow them here."
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return `The gateway refused the log stream (${status}).`
  return null
}

/** One request, from `after` until it ends, breaks or falls silent. */
async function readOnce(after: string | null, stopped: AbortSignal, onEvent: (event: LogEvent) => void): Promise<Ending> {
  const attempt = new AbortController()
  const abort = () => attempt.abort()
  stopped.addEventListener("abort", abort, { once: true })
  let silence: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    clearTimeout(silence)
    silence = setTimeout(abort, SILENCE_MS)
  }
  let events = 0
  try {
    heard()
    const query = after ? `?after=${encodeURIComponent(after)}` : ""
    const res = await authFetch(`/api/logs/stream${query}`, { signal: attempt.signal, cache: "no-store" })
    const refused = refusal(res.status)
    if (refused) return { kind: "refused", message: refused }
    if (!res.ok || !res.body) return { kind: "lost" }
    await readEvents(res.body, heard, (event) => {
      events += 1
      onEvent(event)
    })
    return { kind: events > 0 ? "ended" : "lost" }
  } catch {
    return { kind: "lost" }
  } finally {
    clearTimeout(silence)
    stopped.removeEventListener("abort", abort)
  }
}

function pause(ms: number, stopped: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stopped.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    stopped.addEventListener("abort", done, { once: true })
  })
}

async function follow(follower: LogFollower, stopped: AbortSignal): Promise<void> {
  let after: string | null = null
  let delay = RETRY_MIN_MS
  const receive = (event: LogEvent) => {
    if (stopped.aborted) return
    after = event.cursor
    delay = RETRY_MIN_MS
    follower.onState("live")
    if (event.lines.length > 0) follower.onLines(event.lines)
  }
  while (!stopped.aborted) {
    const ending = await readOnce(after, stopped, receive)
    if (stopped.aborted || ending.kind === "ended") continue
    if (ending.kind === "refused") {
      follower.onState("stopped")
      follower.onRefused(ending.message)
      return
    }
    follower.onState("reconnecting")
    await pause(delay, stopped)
    delay = Math.min(delay * 2, RETRY_MAX_MS)
  }
}

/** Follow the gateway's log until the returned function is called, which also closes the stream. */
export function followLogs(follower: LogFollower): () => void {
  const stopped = new AbortController()
  void follow(follower, stopped.signal)
  return () => stopped.abort()
}
