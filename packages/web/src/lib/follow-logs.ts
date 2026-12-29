import { authFetch } from "@/lib/auth"

/* Reads `GET /api/logs/tail` again and again for as long as it is wanted. Each read carries the cursor of the
 * last one, so nothing is repeated and nothing written in between is missed, including across a dropped
 * connection. Plain reads rather than a stream: the native apps receive a response only once it is whole. */

/** The gap between one read's answer and the next read. */
export const POLL_MS = 1_500
const RETRY_MAX_MS = 10_000
/** A read with no answer after this long is given up on. */
export const TIMEOUT_MS = 10_000

export type LogStreamState = "live" | "reconnecting" | "stopped"

export interface LogFollower {
  onLines: (lines: string[]) => void
  onState: (state: LogStreamState) => void
  /** The gateway refused the read; it is not asked again. */
  onRefused: (message: string) => void
}

interface LogRead {
  lines: string[]
  cursor: string | null
}

type Answer = { kind: "read"; read: LogRead } | { kind: "lost" } | { kind: "refused"; message: string }

function refusal(status: number): string | null {
  if (status === 404) return "This gateway can't stream logs yet. Update it to follow them here."
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return `The gateway refused the log read (${status}).`
  return null
}

async function readOnce(after: string | null, stopped: AbortSignal): Promise<Answer> {
  const attempt = new AbortController()
  const abort = () => attempt.abort()
  stopped.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(abort, TIMEOUT_MS)
  try {
    const query = after ? `?after=${encodeURIComponent(after)}` : ""
    const res = await authFetch(`/api/logs/tail${query}`, { signal: attempt.signal, cache: "no-store" })
    const refused = refusal(res.status)
    if (refused) return { kind: "refused", message: refused }
    if (!res.ok) return { kind: "lost" }
    return { kind: "read", read: (await res.json()) as LogRead }
  } catch {
    return { kind: "lost" }
  } finally {
    clearTimeout(timeout)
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
  let retry = POLL_MS
  while (!stopped.aborted) {
    const answer = await readOnce(after, stopped)
    if (stopped.aborted) return
    if (answer.kind === "refused") {
      follower.onState("stopped")
      follower.onRefused(answer.message)
      return
    }
    if (answer.kind === "lost") {
      follower.onState("reconnecting")
      await pause(retry, stopped)
      retry = Math.min(retry * 2, RETRY_MAX_MS)
      continue
    }
    after = answer.read.cursor
    retry = POLL_MS
    follower.onState("live")
    if (answer.read.lines.length > 0) follower.onLines(answer.read.lines)
    await pause(POLL_MS, stopped)
  }
}

/** Follow the gateway's log until the returned function is called, which also drops the read in flight. */
export function followLogs(follower: LogFollower): () => void {
  const stopped = new AbortController()
  void follow(follower, stopped.signal)
  return () => stopped.abort()
}
