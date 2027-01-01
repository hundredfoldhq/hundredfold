// Which of the agents' changes this reader has yet to see, and when the marks beside them have been seen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type * as Y from "yjs"
import { HUMAN_NOTES_KEY } from "../people"
import { noteChanges, type NoteChange } from "./api"
import { byAgent, inOrder, keepSeen, lastSeen, seenUpTo, touched, unseen, type AgentChanges, type Touched } from "./marks"

/** How long marks are looked at before they go. */
export const SEEN_AFTER_S = 20
const NONE: readonly NoteChange[] = []

function useChanges(id: string, ready: boolean) {
  const query = useQuery({ queryKey: [...HUMAN_NOTES_KEY, id, "changes"], queryFn: () => noteChanges(id), enabled: ready, gcTime: 0, refetchOnWindowFocus: "always" })
  return query.data?.changes ?? NONE
}

/** Counts the document's updates while there is something of it to count. */
function useDocVersion(doc: Y.Doc, watching: boolean): number {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!watching) return
    const heard = () => setVersion((was) => was + 1)
    doc.on("update", heard)
    return () => doc.off("update", heard)
  }, [doc, watching])
  return version
}

export const blockElement = (note: string, block: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-note-tab="${CSS.escape(note)}"] .human-note [data-block-id="${CSS.escape(block)}"]`)

/** Somebody can see it: the app is the window in front, and the block is on the screen. */
function onScreen(element: HTMLElement | null): boolean {
  if (!element || document.visibilityState !== "visible") return false
  const { top, bottom, width } = element.getBoundingClientRect()
  return width > 0 && bottom > 0 && top < window.innerHeight
}

/** Calls `over` with the changes whose marks have been on the screen long enough. */
function useLookedAt(note: string, marked: ReadonlyArray<{ change: string; blocks: string[] }>, over: (changes: string[]) => void): void {
  const seconds = useRef(new Map<string, number>())
  const latest = useRef({ marked, over })
  latest.current = { marked, over }
  const any = marked.length > 0
  useEffect(() => {
    if (!any) return
    const timer = setInterval(() => {
      const done = latest.current.marked.filter(({ change, blocks }) => {
        if (!blocks.some((block) => onScreen(blockElement(note, block)))) return false
        const now = (seconds.current.get(change) ?? 0) + 1
        seconds.current.set(change, now)
        return now >= SEEN_AFTER_S
      }).map(({ change }) => change)
      for (const change of done) seconds.current.delete(change)
      if (done.length) latest.current.over(done)
    }, 1000)
    return () => clearInterval(timer)
  }, [note, any])
}

export interface WaitingChanges extends AgentChanges {
  touched: Touched
  /** The lines that still have a mark. */
  marked: string[]
}

export interface AgentChangesState {
  agents: WaitingChanges[]
  /** The note's blocks, top to bottom. */
  order: string[]
  /** The notice was closed, or the changes were taken back. */
  close(changes: readonly string[]): void
  /** Puts the marks back. */
  mark(changes: readonly string[]): void
}

const with_ = (set: ReadonlySet<string>, more: readonly string[]) => new Set([...set, ...more])

export function useAgentChanges(id: string, doc: Y.Doc, account: string | undefined, ready: boolean): AgentChangesState {
  const changes = useChanges(id, ready && !!account)
  // Read once: what this page marks as seen stays in its notice until it is closed.
  const baseline = useMemo(() => (account ? lastSeen(account, id) : undefined), [account, id])
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [faded, setFaded] = useState<ReadonlySet<string>>(new Set())
  const waiting = useMemo(() => unseen(changes, baseline, Date.now()).filter((change) => !closed.has(change.id)), [changes, baseline, closed])
  const version = useDocVersion(doc, ready && waiting.length > 0)
  const { agents, order } = useMemo(() => ({
    order: waiting.length ? inOrder(doc) : [],
    agents: byAgent(waiting).map((one) => ({
      ...one,
      touched: touched(doc, one.changes),
      marked: touched(doc, one.changes.filter((change) => !faded.has(change.id))).lines,
    })),
  // `version` stands for what the document holds.
  }), [doc, waiting, faded, version])

  useEffect(() => {
    if (!account || (!closed.size && !faded.size)) return
    const upTo = seenUpTo(changes, new Set(waiting.filter((change) => !faded.has(change.id)).map((change) => change.id)))
    if (upTo) keepSeen(account, id, upTo)
  }, [account, id, changes, waiting, closed, faded])

  const marked = waiting.filter((change) => !faded.has(change.id)).map((change) => ({ change: change.id, blocks: change.blocks }))
  useLookedAt(id, marked, useCallback((over: string[]) => setFaded((was) => with_(was, over)), []))

  return {
    agents,
    order,
    close: useCallback((ids) => setClosed((was) => with_(was, ids)), []),
    mark: useCallback((ids) => setFaded((was) => new Set([...was].filter((one) => !ids.includes(one)))), []),
  }
}
