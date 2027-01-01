/* The rows, and what stands in for them: loading, nothing there, nothing matching, a read that failed. */
import { useCallback, useEffect, useRef, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Brain, Clock, Folder, Lock, Search } from "@/components/ui/icon"
import { Skeleton } from "@/components/ui/skeleton"
import type { MemoryEntryWire } from "@/lib/memory-api"
import { KIND_WORD, shortDate, whoName } from "./labels"
import { StateMark } from "./state-mark"
import type { MemoryList } from "./use-memory"

/** A word as the gateway's search takes one. Split on it, and the odd parts are the words. */
const WORD = /([\p{L}\p{N}\p{M}]+)/u

/** The text with the search's words marked, whole words only, as the search matches them: "to" is not in "told".
 *  A word of one letter would mark half the page. */
export function Marked({ text, query }: { text: string; query: string }) {
  const words = new Set(query.toLowerCase().split(WORD).filter((word, index) => index % 2 === 1 && word.length > 1))
  if (words.size === 0) return <>{text}</>
  // What lies between two marks is one piece: a node for every word of a long row makes opening one slow.
  const pieces: ReactNode[] = []
  let plain = ""
  text.split(WORD).forEach((part, index) => {
    if (!words.has(part.toLowerCase())) return void (plain += part)
    pieces.push(plain, <mark key={index} className="mem-hl">{part}</mark>)
    plain = ""
  })
  return <>{[...pieces, plain].filter((piece) => piece !== "")}</>
}

interface RowProps {
  entry: MemoryEntryWire
  query: string
  /** Say which store each row is in, where the list holds more than one. */
  withStore: boolean
  degraded: boolean
  /** Its details are open beside the list. */
  open: boolean
  onOpen: (id: string) => void
}

function RowFacts({ entry, withStore, degraded }: Pick<RowProps, "entry" | "withStore" | "degraded">) {
  return (
    <span className="mem-row__m">
      {withStore && (
        <span className="mem-store" title={entry.storeName}>{entry.private && <Lock size={11} aria-hidden />}<span>{entry.storeName}</span></span>
      )}
      <span>{KIND_WORD[entry.kind]}</span>
      <span className="mem-row__who">{entry.deposited ? "Filed by " : ""}{whoName(entry.writer)}</span>
      {entry.project && <span className="mem-row__proj"><Folder size={12} aria-hidden /><span><span className="sr-only">Project </span>{entry.project.name}</span></span>}
      <time className="mem-row__date" dateTime={entry.createdAt}>{shortDate(entry.createdAt)}</time>
      <StateMark entry={entry} />
      {degraded && !entry.indexed && <span className="mem-str" data-bars="2"><Clock size={12} aria-hidden /><span>Not indexed yet</span></span>}
    </span>
  )
}

function Row({ entry, query, withStore, degraded, open, onOpen }: RowProps) {
  return (
    <li className="mem-row">
      <button type="button" className="mem-row__main" data-opens={entry.id} aria-current={open || undefined} onClick={() => onOpen(entry.id)}>
        <span className="mem-row__t"><Marked text={entry.text} query={query} /></span>
        <RowFacts entry={entry} withStore={withStore} degraded={degraded} />
      </button>
    </li>
  )
}

export interface MoreState {
  shown: number
  /** Null where there is no count to show, as for a search. */
  total: number | null
  hasMore: boolean
  loadingMore: boolean
  moreFailed: boolean
  searching?: boolean
  loadMore: () => void
}

function moreWord({ loadingMore, moreFailed, searching }: MoreState): string {
  if (loadingMore) return "Loading…"
  if (moreFailed) return "Try again"
  return searching ? "Show more" : "Load more"
}

/**
 * The button under a list that has more to give. The last page takes it away, and the focus would go to the top of the
 * document: it goes to the first of what arrived instead, which `arrived` finds by its place. Whoever has moved on since
 * asking, to type somewhere, keeps the focus there.
 */
export function More(props: MoreState & { arrived: (first: number) => HTMLElement | null | undefined }) {
  const { shown, total, hasMore, loadingMore, moreFailed, loadMore, arrived } = props
  // Where the first row of the next page will be, from when it is asked for until that is settled either way.
  const asked = useRef<number | null>(null)
  // Whether the button has the focus. It sends no blur when it is taken away with it.
  const held = useRef(false)
  useEffect(() => {
    const first = asked.current
    if (loadingMore) return
    asked.current = null
    if (hasMore) return
    const lost = held.current && document.activeElement === document.body
    held.current = false
    if (lost && first !== null) arrived(first)?.focus()
  }, [shown, hasMore, loadingMore, arrived])
  if (!hasMore) return null
  const count = shown.toLocaleString("en-GB")
  return (
    <div
      className="mem-more" onFocus={() => { held.current = true }}
      // A window switched away from blurs the button and leaves it the focus, which it still has on the way back.
      onBlur={(event) => { if (!event.currentTarget.contains(document.activeElement)) held.current = false }}
    >
      <span>{total === null ? `${count} shown` : `${count} of ${total.toLocaleString("en-GB")} shown`}</span>
      {moreFailed && !loadingMore && <span role="alert" className="mem-error">Could not load more.</span>}
      {/* Not `disabled` while it loads: a disabled button drops the focus it holds. */}
      <Button variant="secondary" aria-disabled={loadingMore || undefined} onClick={() => { if (!loadingMore) { asked.current = shown; loadMore() } }}>
        {moreWord(props)}
      </Button>
    </div>
  )
}

export function Rows({ list, query, withStore, open, onOpen }: { list: MemoryList; query: string; withStore: boolean; open: string | null; onOpen: (id: string) => void }) {
  const rows = useRef<HTMLUListElement>(null)
  const arrived = useCallback((first: number) => rows.current?.children[first]?.querySelector("button"), [])
  return (
    <>
      <ul className="mem-rows" ref={rows}>
        {list.entries.map((entry) => (
          <Row key={entry.id} entry={entry} query={query} withStore={withStore} degraded={list.degraded} open={entry.id === open} onOpen={onOpen} />
        ))}
      </ul>
      <More {...list} shown={list.entries.length} arrived={arrived} />
    </>
  )
}

const SKELETON = [[96, 58, 44], [82, 0, 52], [91, 34, 40], [74, 0, 48], [88, 61, 46], [79, 0, 38]] as const

export function LoadingRows({ label = "Loading entries…" }: { label?: string }) {
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">{label}</p>
      <ul className="mem-rows" aria-hidden>
        {SKELETON.map(([first, second, facts], index) => (
          <li key={index} className="mem-row mem-row--loading">
            <Skeleton height={14} width={`${first}%`} />
            {second > 0 && <Skeleton height={14} width={`${second}%`} />}
            <Skeleton height={10} width={`${facts}%`} />
          </li>
        ))}
      </ul>
    </div>
  )
}

export function EmptyState({ icon = "memory", title, children, action }: {
  icon?: "memory" | "search"
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  const Icon = icon === "search" ? Search : Brain
  return (
    <div className="mem-empty">
      <span className="mem-empty__ic"><Icon size={24} aria-hidden /></span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  )
}
