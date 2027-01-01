/* A section's list: its controls, what it has to say, and the rows. */
import { Button } from "@/components/ui/button"
import { AlertTriangle } from "@/components/ui/icon"
import { ApiError } from "@/lib/api"
import type { MemoryStatusWire, MemoryStoreWire } from "@/lib/memory-api"
import { ActivityFilterBar, ActivityLines, type ActivityViewProps } from "./activity"
import { EmptyState, LoadingRows, Rows } from "./entry-list"
import { cleared, isNarrowed, searchText, type MemoryFilters } from "./filters"
import { forget, type Outcome } from "./outcomes"
import type { MemoryList } from "./use-memory"
import type { MemoryTab } from "./use-memory-address"
import { useKeptFocus } from "./use-kept-focus"

const BACKEND_REASON: Record<string, string> = {
  down: "The search server is not answering, so search matches words, not meaning.",
  open: "The search server accepts requests without a key, so memory will not use it.",
  unauthorised: "The search server refused the key.",
}

function waiting({ pendingJobs, oldestPendingAt }: MemoryStatusWire): string {
  if (pendingJobs === 0) return ""
  const minutes = oldestPendingAt ? Math.max(1, Math.round((Date.now() - Date.parse(oldestPendingAt)) / 60_000)) : 0
  const changes = pendingJobs === 1 ? "1 change is" : `${pendingJobs.toLocaleString("en-GB")} changes are`
  return ` ${changes} waiting${minutes ? `, the oldest for ${minutes === 1 ? "1 minute" : `${minutes.toLocaleString("en-GB")} minutes`}` : ""}.`
}

/** "Word search only", with the reason for the operator, who alone is told it. */
export function Degraded({ status, degraded }: { status: MemoryStatusWire | undefined; degraded: boolean }) {
  const broken = status && status.backend.state !== "ok" ? status : null
  if (!broken && !degraded) return null
  const reason = broken ? `${BACKEND_REASON[broken.backend.state]}${waiting(broken)}` : "Search matches words, not meaning, for now."
  return (
    <div className="mem-note mem-note--warning" role="status">
      <AlertTriangle size={16} aria-hidden />
      <p><strong>Word search only.</strong> {reason}</p>
    </div>
  )
}

export interface ContentProps {
  tab: MemoryTab
  list: MemoryList
  filters: MemoryFilters
  onChange: (next: MemoryFilters) => void
  store: MemoryStoreWire | undefined
  onAdd: (() => void) | null
  open: string | null
  onOpen: (id: string) => void
}

const inStore = (store: MemoryStoreWire | undefined): string => (store ? ` in ${store.name}` : "")

/** An empty section other than the entries themselves. */
function emptySection(tab: MemoryTab, store: MemoryStoreWire | undefined) {
  if (tab === "pinned") {
    return <EmptyState title={`Nothing pinned${inStore(store)}`}>A pinned entry never fades or gets archived. Pin one from its details.</EmptyState>
  }
  return <EmptyState title={`Nothing archived${inStore(store)}`}>Entries that were archived, or faded from disuse, are listed here and can be restored.</EmptyState>
}

function Nothing({ tab, filters, onChange, store, onAdd }: ContentProps) {
  if (isNarrowed(filters)) {
    return (
      <EmptyState icon="search" title="No entries match" action={<Button variant="secondary" onClick={() => onChange(cleared(filters))}>Clear all</Button>}>
        Nothing in {filters.store ? "this store" : "the stores you can read"} matches this search and these filters.
      </EmptyState>
    )
  }
  if (tab !== "entries") return emptySection(tab, store)
  const where = !store ? "as they work" : store.kind === "company" ? "when something is for everyone" : `as they work on ${store.name} Todos`
  return (
    <EmptyState
      title={store ? `Nothing remembered in ${store.name} yet` : "Nothing remembered yet"}
      action={onAdd && <Button variant="secondary" onClick={onAdd}>Add entry</Button>}
    >
      Agents write here {where}.{onAdd ? " You can add an entry yourself too." : ""}
    </EmptyState>
  )
}

/** A read that failed with nothing to show for it. */
function Failed({ list, filters, onChange }: ContentProps) {
  if (list.error instanceof ApiError && list.error.code === "store_not_available") {
    return (
      <EmptyState title="That store is not available to you" action={<Button variant="secondary" onClick={() => onChange({ ...filters, store: null })}>Show all stores</Button>}>
        It may have been closed to you, or it may not exist.
      </EmptyState>
    )
  }
  // Not `disabled` while it tries: a disabled button drops the focus it holds.
  const retry = (
    <Button variant="secondary" aria-disabled={list.retrying || undefined} onClick={() => { if (!list.retrying) list.retry() }}>
      {list.retrying ? "Trying again…" : "Try again"}
    </Button>
  )
  return (
    <EmptyState title="Memory could not be read" action={retry}>
      The gateway did not answer. It may be restarting.
    </EmptyState>
  )
}

function Content(props: ContentProps) {
  const { list, filters, open, onOpen } = props
  if (list.entries.length === 0) {
    if (list.error) return <Failed {...props} />
    return list.isPending ? <LoadingRows /> : <Nothing {...props} />
  }
  return <Rows list={list} query={searchText(filters)} withStore={filters.store === null} open={open} onOpen={onOpen} />
}

/**
 * How the last changes went, for the entries not open beside the list: an open one says its own. A failure names its
 * entry, can be gone to and can be put aside.
 */
export function Notices({ viewer, quotable, outcomes, open, onOpen }: {
  viewer: string
  /** The stores whose entries may be quoted. */
  quotable: ReadonlySet<string>
  outcomes: readonly Outcome[]
  open: string | null
  onOpen: (id: string) => void
}) {
  const about = (each: Outcome | undefined) => (each?.about && (each.store === undefined || quotable.has(each.store)) ? each.about : null)
  const elsewhere = outcomes.filter((each) => each.entryId !== open)
  const done = elsewhere.findLast((each) => each.ok)
  return (
    <>
      <p className="mem-added" role="status">
        {done?.words && about(done) ? <span className="mem-failed__t">“{about(done)}” </span> : null}{done?.words}
      </p>
      {elsewhere.filter((each) => !each.ok).map((each) => (
        <div key={each.entryId} className="mem-failed" role="alert">
          <p className="mem-error">{about(each) ? <span className="mem-failed__t">“{about(each)}” </span> : null}{each.words}</p>
          <div className="mem-failed__a">
            <button type="button" className="mem-go" data-opens={each.entryId} onClick={() => onOpen(each.entryId)}>Open entry</button>
            <button type="button" className="mem-go" onClick={() => forget(viewer, each.entryId)}>Dismiss</button>
          </div>
        </div>
      ))}
    </>
  )
}

const PINNED_NOTE = "Pinned entries never fade and are never archived. New chats are given them. Agents can pin too."

/** A section of entries. `controls` is its search, order and filters, drawn for the screen it is on. */
export function EntriesList({ controls, ...content }: ContentProps & { controls: React.ReactNode }) {
  const kept = useKeptFocus<HTMLDivElement>()
  return (
    <>
      {content.tab === "pinned" && <p className="mem-pinned-note">{PINNED_NOTE}</p>}
      {controls}
      <div {...kept} className="mem-list" data-scrollable>
        <Content {...content} />
      </div>
    </>
  )
}

export function ActivityList(props: ActivityViewProps) {
  const kept = useKeptFocus<HTMLDivElement>()
  return (
    <>
      <ActivityFilterBar {...props} />
      <div {...kept} className="mem-list" data-scrollable>
        <ActivityLines {...props} />
      </div>
    </>
  )
}
