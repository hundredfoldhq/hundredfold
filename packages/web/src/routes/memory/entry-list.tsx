/* The rows, and what stands in for them: loading, nothing there, nothing matching, a read that failed. */
import { useEffect, useRef, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Brain, Clock, Folder, Lock, Search } from "@/components/ui/icon"
import { Skeleton } from "@/components/ui/skeleton"
import type { MemoryEntryWire } from "@/lib/memory-api"
import { KIND_WORD, shortDate, whoName } from "./labels"
import { StateMark } from "./state-mark"
import type { MemoryList } from "./use-memory"

const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The text with the search's words marked. A word of one letter would mark half the page. */
export function Marked({ text, query }: { text: string; query: string }) {
  const words = query.split(/\s+/).filter((word) => word.length > 1).map(escaped)
  if (words.length === 0) return <>{text}</>
  // Split on a capturing group: the odd parts are the matches.
  const parts = text.split(new RegExp(`(${words.join("|")})`, "gi"))
  return <>{parts.map((part, index) => (index % 2 ? <mark key={index} className="mem-hl">{part}</mark> : part))}</>
}

interface RowProps {
  entry: MemoryEntryWire
  query: string
  /** Say which store each row is in, where the list holds more than one. */
  withStore: boolean
  degraded: boolean
}

function RowFacts({ entry, withStore, degraded }: Omit<RowProps, "query">) {
  return (
    <p className="mem-row__m">
      {withStore && (
        <span className="mem-store" title={entry.storeName}>{entry.private && <Lock size={11} aria-hidden />}<span>{entry.storeName}</span></span>
      )}
      <span>{KIND_WORD[entry.kind]}</span>
      <span className="mem-row__who">{entry.deposited ? "Filed by " : ""}{whoName(entry.writer)}</span>
      {entry.project && <span className="mem-row__proj"><Folder size={12} aria-hidden /><span><span className="sr-only">Project </span>{entry.project.name}</span></span>}
      <time className="mem-row__date" dateTime={entry.createdAt}>{shortDate(entry.createdAt)}</time>
      <StateMark entry={entry} />
      {degraded && !entry.indexed && <span className="mem-str" data-bars="2"><Clock size={12} aria-hidden /><span>Not indexed yet</span></span>}
    </p>
  )
}

function Row({ entry, query, withStore, degraded }: RowProps) {
  return (
    // Focusable from the script alone: where the focus goes when the button that fetched the row is gone.
    <li className="mem-row" tabIndex={-1}>
      <p className="mem-row__t"><Marked text={entry.text} query={query} /></p>
      <RowFacts entry={entry} withStore={withStore} degraded={degraded} />
    </li>
  )
}

function moreWord({ loadingMore, moreFailed, searching }: MemoryList): string {
  if (loadingMore) return "Loading…"
  if (moreFailed) return "Try again"
  return searching ? "Show more" : "Load more"
}

function More({ list, onMore, onHeld }: { list: MemoryList; onMore: () => void; onHeld: (held: boolean) => void }) {
  const shown = list.entries.length.toLocaleString("en-GB")
  if (!list.hasMore) return null
  return (
    <div className="mem-more" onFocus={() => onHeld(true)} onBlur={() => onHeld(false)}>
      <span>{list.total === null ? `${shown} shown` : `${shown} of ${list.total.toLocaleString("en-GB")} shown`}</span>
      {list.moreFailed && !list.loadingMore && <span role="alert" className="mem-error">Could not load more.</span>}
      {/* Not `disabled` while it loads: a disabled button drops the focus it holds. */}
      <Button variant="secondary" aria-disabled={list.loadingMore || undefined} onClick={() => { if (!list.loadingMore) onMore() }}>
        {moreWord(list)}
      </Button>
    </div>
  )
}

export function Rows({ list, query, withStore }: { list: MemoryList; query: string; withStore: boolean }) {
  const rows = useRef<HTMLUListElement>(null)
  // Where the first row of the next page will be, from when it is asked for until that is settled either way.
  const asked = useRef<number | null>(null)
  // Whether the button has the focus. It sends no blur when it is taken away with it.
  const held = useRef(false)
  const more = () => { asked.current = list.entries.length; list.loadMore() }
  useEffect(() => {
    const first = asked.current
    if (list.loadingMore) return
    asked.current = null
    if (list.hasMore) return
    // The last page takes the button with it, and the focus would go to the top of the document. Whoever has moved on
    // since asking, to type somewhere, keeps the focus there.
    const lost = held.current && document.activeElement === document.body
    held.current = false
    if (lost && first !== null) (rows.current?.children[first] as HTMLElement | undefined)?.focus()
  }, [list.entries.length, list.hasMore, list.loadingMore])
  return (
    <>
      <ul className="mem-rows" ref={rows}>
        {list.entries.map((entry) => <Row key={entry.id} entry={entry} query={query} withStore={withStore} degraded={list.degraded} />)}
      </ul>
      <More list={list} onMore={more} onHeld={(now) => { held.current = now }} />
    </>
  )
}

const SKELETON = [[96, 58, 44], [82, 0, 52], [91, 34, 40], [74, 0, 48], [88, 61, 46], [79, 0, 38]] as const

export function LoadingRows() {
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">Loading entries…</p>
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
