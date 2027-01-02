// Which of the agents' changes this reader has yet to see, and when the marks beside them have been seen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type * as Y from "yjs"
import { HUMAN_NOTES_KEY } from "../people"
import { noteChanges, type NoteChange } from "./api"
import { anything, byAgent, inOrder, keepSeen, lastSeen, seenUpTo, touched, unseen, type AgentChanges, type Touched } from "./marks"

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

const rectOf = (element: Element | null | undefined) => element?.getBoundingClientRect()

/** The part of the window the note shows in: its page's scroller, or its canvas. */
function shownPart(block: Element) {
  const view = rectOf(block.closest(".affine-page-viewport, .affine-edgeless-viewport"))
  return {
    top: Math.max(view?.top ?? 0, 0),
    bottom: Math.min(view?.bottom ?? window.innerHeight, window.innerHeight),
    left: Math.max(view?.left ?? 0, 0),
    right: Math.min(view?.right ?? window.innerWidth, window.innerWidth),
  }
}

/** Somebody can see it: the app is the window in front, and the block is where the words show, with nothing over them. */
function onScreen(element: HTMLElement | null): boolean {
  if (!element || document.visibilityState !== "visible") return false
  if (element.checkVisibility && !element.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false
  const { top, bottom, left, right, width } = element.getBoundingClientRect()
  const shown = shownPart(element)
  return width > 0 && bottom > shown.top && top < shown.bottom && right > shown.left && left < shown.right
}

/** One line of one change: a later change to the same line is marked again. */
const keyOf = (change: string, line: string) => `${change}/${line}`

/** Calls `over` with the marks that have been on the screen long enough, each by itself. */
function useLookedAt(note: string, marked: ReadonlyArray<{ key: string; line: string }>, over: (keys: string[]) => void): void {
  const seconds = useRef(new Map<string, number>())
  const latest = useRef({ marked, over })
  latest.current = { marked, over }
  const any = marked.length > 0
  useEffect(() => {
    if (!any) return
    const timer = setInterval(() => {
      const done = latest.current.marked.filter(({ key, line }) => {
        if (!onScreen(blockElement(note, line))) return false
        const now = (seconds.current.get(key) ?? 0) + 1
        seconds.current.set(key, now)
        return now >= SEEN_AFTER_S
      }).map(({ key }) => key)
      for (const key of done) seconds.current.delete(key)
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
  /** Every change of this agent's that the history holds. */
  known(agent: string): string[]
  /** The notice was closed, or the changes were taken back. */
  close(changes: readonly string[]): void
  /** Puts the marks back. */
  mark(changes: readonly string[]): void
}

const with_ = (set: ReadonlySet<string>, more: readonly string[]) => new Set([...set, ...more])

/** Each change that is still to be told of, with the lines of it that have not been looked at. */
function lookedOver(doc: Y.Doc, waiting: readonly NoteChange[], all: readonly NoteChange[], order: readonly string[], seen: ReadonlySet<string>) {
  return waiting.map((change) => {
    const found = touched(doc, [change], all, order)
    const left = found.lines.filter((line) => !seen.has(keyOf(change.id, line)))
    // Over once every line of it that is there has been looked at. With none there, only closing the notice ends it.
    return { change, left, over: !anything(found) || (found.lines.length > 0 && !left.length) }
  })
}

export function useAgentChanges(id: string, doc: Y.Doc, account: string | undefined, ready: boolean): AgentChangesState {
  const changes = useChanges(id, ready && !!account)
  // Read once: what this page marks as seen stays in its notice until it is closed.
  const baseline = useMemo(() => (account ? lastSeen(account, id) : undefined), [account, id])
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set())
  const waiting = useMemo(() => unseen(changes, baseline, Date.now()).filter((change) => !closed.has(change.id)), [changes, baseline, closed])
  const version = useDocVersion(doc, ready && waiting.length > 0)
  const { agents, order, looked } = useMemo(() => {
    const order = waiting.length ? inOrder(doc) : []
    const looked = lookedOver(doc, waiting, changes, order, seen)
    const agents = byAgent(waiting).map((one) => ({
      ...one,
      touched: touched(doc, one.changes, changes, order),
      marked: looked.filter(({ change }) => change.by === one.agent).flatMap(({ left }) => left),
    })).filter((one) => anything(one.touched))
    return { agents, order, looked }
  // `version` stands for what the document holds.
  }, [doc, changes, waiting, seen, version])

  useEffect(() => {
    if (!account || (!closed.size && !seen.size)) return
    const upTo = seenUpTo(changes, new Set(looked.filter((one) => !one.over).map((one) => one.change.id)))
    if (upTo) keepSeen(account, id, upTo)
  }, [account, id, changes, looked, closed, seen])

  const marked = looked.flatMap(({ change, left }) => left.map((line) => ({ key: keyOf(change.id, line), line })))
  useLookedAt(id, marked, useCallback((keys: string[]) => setSeen((was) => with_(was, keys)), []))

  return {
    agents,
    order,
    known: (agent) => changes.filter((change) => change.by === agent).map((change) => change.id),
    close: useCallback((ids) => setClosed((was) => with_(was, ids)), []),
    mark: useCallback((ids) => setSeen((was) => new Set([...was].filter((key) => !ids.some((one) => key.startsWith(`${one}/`))))), []),
  }
}
