/* The Memory page (specs/017-memory-stores, Story 3): what agents remember, for the operator and for board members. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { Button } from "@/components/ui/button"
import { AlertTriangle, ArrowLeft, Plus } from "@/components/ui/icon"
import { useMember } from "@/hooks/use-principal"
import { ApiError } from "@/lib/api"
import type { MemoryStatusWire, MemoryStoreWire } from "@/lib/memory-api"
import { useIsBoardMobile } from "@/routes/todos/board/phone-board"
import { useAddDraft } from "./add-draft"
import { AddEntry } from "./add-entry"
import { EmptyState, LoadingRows, Rows } from "./entry-list"
import { useFilterFields } from "./filter-fields"
import { cleared, isNarrowed, searchText, type MemoryFilters } from "./filters"
import { takesEntries } from "./labels"
import { StoreSelect, StoreSheetButton } from "./store-switcher"
import { DesktopToolbar, PhoneToolbar, type ToolbarProps } from "./toolbar"
import { useMemoryList, useMemoryStatus, useMemoryStores, useSeenWriters, type MemoryList } from "./use-memory"
import { useKeptFocus } from "./use-kept-focus"
import { useMemoryAddress } from "./use-memory-address"
import "./memory.css"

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
function Degraded({ status, degraded }: { status: MemoryStatusWire | undefined; degraded: boolean }) {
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

interface ContentProps {
  list: MemoryList
  filters: MemoryFilters
  onChange: (next: MemoryFilters) => void
  store: MemoryStoreWire | undefined
  onAdd: (() => void) | null
}

function Nothing({ filters, onChange, store, onAdd }: ContentProps) {
  if (isNarrowed(filters)) {
    return (
      <EmptyState icon="search" title="No entries match" action={<Button variant="secondary" onClick={() => onChange(cleared(filters))}>Clear all</Button>}>
        Nothing in {filters.store ? "this store" : "the stores you can read"} matches this search and these filters.
      </EmptyState>
    )
  }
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
  const { list, filters } = props
  if (list.entries.length === 0) {
    if (list.error) return <Failed {...props} />
    return list.isPending ? <LoadingRows /> : <Nothing {...props} />
  }
  return <Rows list={list} query={searchText(filters)} withStore={filters.store === null} />
}

/** "Added to Support.", said once and gone when the list is asked something else. */
function useAdded(filters: MemoryFilters, adding: boolean) {
  const [added, setAdded] = useState<string | null>(null)
  const asked = JSON.stringify(filters)
  useEffect(() => { setAdded(null) }, [asked])
  useEffect(() => { if (adding) setAdded(null) }, [adding])
  return [added, setAdded] as const
}

/** The button that opened "New entry" takes the focus back when it closes, unless it is in use elsewhere by then. */
function useReturnFocus(adding: boolean) {
  const button = useRef<HTMLButtonElement>(null)
  const was = useRef(adding)
  useEffect(() => {
    if (was.current && !adding && document.activeElement === document.body) button.current?.focus()
    was.current = adding
  }, [adding])
  return button
}

function useMemoryPage(phone: boolean) {
  const member = useMember()
  const address = useMemoryAddress(phone)
  const { filters, setFilters, adding } = address
  const read = useMemoryStores()
  const { stores } = read
  const list = useMemoryList(filters)
  const seen = useSeenWriters(list.entries)
  const status = useMemoryStatus(!member).data
  const fields = useFilterFields({ filters, onChange: setFilters, stores, seen })
  const [draft, setDraft, dropDraft] = useAddDraft(member?.user.id ?? "operator")
  const [added, setAdded] = useAdded(filters, adding)
  const [failed, setFailed] = useState<string | null>(null)
  return {
    ...address, member, stores, list, status, fields, draft, setDraft, dropDraft, added, setAdded, setFailed, read,
    // About words that are still here: once they are thrown away there is nothing to say.
    failed: draft.text ? failed : null,
    writable: stores.filter(takesEntries),
    addButton: useReturnFocus(adding),
  }
}

type Page = ReturnType<typeof useMemoryPage>

/** Whether "Add" means something here: in one store, whether that one takes entries; across them, whether any does. */
function mayAddHere({ stores, writable, filters }: Page): boolean {
  const shown = stores.find((each) => each.id === filters.store)
  return shown ? takesEntries(shown) : writable.length > 0
}

function AddButton({ page, phone }: { page: Page; phone: boolean }) {
  // Kept while the panel is open, even if the store has just closed: the focus comes back to it.
  if (!mayAddHere(page) && !page.adding) return null
  return (
    <Button ref={page.addButton} className={phone ? "mem-add-touch" : undefined} onClick={page.openAdd}>
      <Plus size={16} aria-hidden />Add
    </Button>
  )
}

function Controls({ page, phone }: { page: Page; phone: boolean }) {
  const props: ToolbarProps = { filters: page.filters, onChange: page.setFilters, onQuery: (q) => page.patchFilters({ q }), fields: page.fields, total: page.list.total, degraded: page.list.degraded }
  return phone ? <PhoneToolbar {...props} action={<AddButton page={page} phone />} /> : <DesktopToolbar {...props} />
}

function Header({ page, phone }: { page: Page; phone: boolean }) {
  const Switcher = phone ? StoreSheetButton : StoreSelect
  return (
    <header className="mem-head">
      <h1>Memory</h1>
      <Switcher stores={page.stores} store={page.filters.store} member={!!page.member} onPick={(store) => page.patchFilters({ store })} />
      {!phone && <><span className="mem-grow" /><AddButton page={page} phone={false} /></>}
    </header>
  )
}

function Column({ page, phone }: { page: Page; phone: boolean }) {
  const store = page.stores.find((each) => each.id === page.filters.store)
  return (
    <div className="mem-col">
      <Degraded status={page.status} degraded={page.list.degraded} />
      <Controls page={page} phone={phone} />
      <p className="mem-added" role="status">{page.added && `Added to ${page.added}.`}</p>
      {page.failed && !page.adding && <p className="mem-added mem-error" role="alert">Your entry was not added. Its text is kept in New entry.</p>}
      <div {...useKeptFocus<HTMLDivElement>()} className="mem-list" data-scrollable>
        <Content list={page.list} filters={page.filters} onChange={page.setFilters} store={store} onAdd={mayAddHere(page) ? page.openAdd : null} />
      </div>
    </div>
  )
}

function Frame({ page, phone, children }: { page: Page; phone: boolean; children: ReactNode }) {
  return (
    <PageLayout hideMobileTabBar={phone && page.adding}>
      <div className="mem" data-phone={phone || undefined}>{children}</div>
    </PageLayout>
  )
}

export default function MemoryPage() {
  const phone = useIsBoardMobile()
  const page = useMemoryPage(phone)
  const form = page.adding && (
    <AddEntry
      phone={phone} stores={page.writable} current={page.filters.store} draft={page.draft} onDraft={page.setDraft} onClose={page.closeAdd}
      onSent={page.dropDraft} onAdded={page.setAdded} failed={page.failed} onFailed={page.setFailed}
      unread={page.read.unread} onRetry={page.read.retry} retrying={page.read.retrying}
    />
  )
  // On a phone "New entry" is a view of its own, pushed over the list.
  if (phone && form) return <Frame page={page} phone>{form}</Frame>
  return (
    <Frame page={page} phone={phone}>
      {page.member && <Link to="/" className="mem-up"><ArrowLeft size={16} aria-hidden /><span>Your boards</span></Link>}
      <Header page={page} phone={phone} />
      <div className={`mem-body ${form ? "has-side" : ""}`}>
        <Column page={page} phone={phone} />
        {form}
      </div>
    </Frame>
  )
}
