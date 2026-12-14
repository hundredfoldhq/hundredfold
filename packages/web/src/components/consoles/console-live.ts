import { useSyncExternalStore } from "react"

/**
 * What the open console views have seen of their shells. The session record does not track a shell (a terminal
 * session's `status` is never updated); its terminal socket does, so each mounted console terminal reports what
 * its socket last said, and the Consoles sidebar and the details panel read it. A console no view has attached to
 * since the page loaded has no entry: its state is unknown, and nothing claims one for it.
 */
export type ConsoleLive =
  | { state: "connecting" }
  | { state: "running" }
  | { state: "exited"; code: number | null }

const live = new Map<string, ConsoleLive>()
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<string, ConsoleLive> = new Map()

function publish(): void {
  snapshot = new Map(live)
  for (const listener of listeners) listener()
}

/** A console view reports its shell; null forgets it (its session is gone). An exit stays until the shell runs again. */
export function reportConsoleLive(sessionId: string, next: ConsoleLive | null): void {
  const current = live.get(sessionId)
  if (next === null) {
    if (!current) return
    live.delete(sessionId)
  } else {
    if (current && current.state === next.state && (current.state !== "exited" || current.code === (next as { code: number | null }).code)) return
    live.set(sessionId, next)
  }
  publish()
}

/** A view stopped watching: a shell it saw running is no longer known to be, while an exit is still true. */
export function releaseConsoleLive(sessionId: string): void {
  const current = live.get(sessionId)
  if (current && current.state !== "exited") {
    live.delete(sessionId)
    publish()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getSnapshot = () => snapshot

export function useConsoleLiveMap(): ReadonlyMap<string, ConsoleLive> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useConsoleLive(sessionId: string): ConsoleLive | undefined {
  return useConsoleLiveMap().get(sessionId)
}

/** The words a console's state is shown with, never colour alone. Null when nothing is known. */
export function consoleLiveLabel(state: ConsoleLive | undefined): string | null {
  if (!state) return null
  if (state.state === "running") return "Running"
  if (state.state === "connecting") return "Connecting"
  return state.code === null ? "Exited" : `Exit ${state.code}`
}

/** What is known of a console now, outside React. */
export function readConsoleLive(sessionId: string): ConsoleLive | undefined {
  return live.get(sessionId)
}

/** Tests only: forget every report. */
export function resetConsoleLiveForTests(): void {
  live.clear()
  publish()
}
