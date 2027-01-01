/* The Memory page (specs/017-memory-stores, Story 3): what agents remember, for the operator and for board members. */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Plus } from "@/components/ui/icon"
import { useMember, usePrincipal } from "@/hooks/use-principal"
import { useIsBoardMobile } from "@/routes/todos/board/phone-board"
import { UNCONFIRMED, useAddDraft } from "./add-draft"
import { AddEntry } from "./add-entry"
import { ActivityList, Degraded, EntriesList, Notices } from "./column"
import { LoadingRows } from "./entry-list"
import { EntryPanel } from "./entry-panel"
import { useFilterFields } from "./filter-fields"
import type { MemoryState } from "./filters"
import { storeNamer } from "./history"
import { takesEntries } from "./labels"
import { forgetStores } from "./lost-stores"
import { forgetDone, useOutcomes } from "./outcomes"
import { PrivateNote } from "./private-note"
import { useReviewCount } from "./review-counts"
import { StoreSelect, StoreSheetButton } from "./store-switcher"
import { MemoryTabs } from "./tabs"
import { DesktopToolbar, PhoneToolbar, type ToolbarProps } from "./toolbar"
import { useActivity } from "./use-activity"
import { useMemoryList, useMemoryStatus, useMemoryStores, useSeenWriters } from "./use-memory"
import { useMemoryAddress, type MemoryTab } from "./use-memory-address"
import "./memory.css"

const ReviewTab = lazy(() => import("./review/review-tab"))

const STATE: Record<MemoryTab, MemoryState> = { entries: "live", pinned: "pinned", review: "live", archive: "archived", activity: "live" }

/** "Added to Support.", said once and gone when the list is asked something else, as is whatever else went well. */
function useSaid(viewer: string, asked: string, adding: boolean) {
  const [added, setAdded] = useState<string | null>(null)
  const was = useRef(asked)
  useEffect(() => { setAdded(null) }, [asked])
  useEffect(() => { if (adding) setAdded(null) }, [adding])
  useEffect(() => {
    // Not on the way in: what was answered while the page was away is still to be said.
    if (was.current === asked) return
    was.current = asked
    forgetDone(viewer)
  }, [viewer, asked])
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

/** A closed entry gives the focus back to the row that opened it, or to the list where that row is gone. */
function useReturnToRow(entry: string | null) {
  const was = useRef(entry)
  useEffect(() => {
    const closed = was.current
    was.current = entry
    if (closed === null || entry !== null || document.activeElement !== document.body) return
    // Within the list: a notice above it may name the same entry, and is not where it was opened from.
    const row = document.querySelector<HTMLElement>(`.mem .mem-list [data-opens="${CSS.escape(closed)}"]`)
    if (row) return row.focus()
    const list = document.querySelector<HTMLElement>(".mem .mem-list")
    if (!list) return
    list.tabIndex = -1
    list.focus({ preventScroll: true })
    list.addEventListener("blur", () => list.removeAttribute("tabindex"), { once: true })
  }, [entry])
}

/** Once the stores are read afresh, the words of any entry in one the viewer no longer reads are dropped. Answers the
 *  stores that may be quoted from: none until they have been read. */
function useForgetLost(viewer: string, { stores, answered, retrying }: ReturnType<typeof useMemoryStores>): ReadonlySet<string> {
  const readable = useMemo(() => new Set(answered ? stores.map((store) => store.id) : []), [stores, answered])
  useEffect(() => {
    if (answered && !retrying) forgetStores(viewer, (store) => !readable.has(store))
  }, [viewer, readable, answered, retrying])
  return readable
}

function useMemoryPage(phone: boolean) {
  const member = useMember()
  // Each owner account is the operator, and still its own person here.
  const viewer = usePrincipal()?.user?.id ?? "operator"
  const address = useMemoryAddress(phone)
  const { filters, setFilters, adding, entry, tab, activity: picked, closeEntry } = address
  const read = useMemoryStores()
  const { stores } = read
  const quotable = useForgetLost(viewer, read)
  const list = useMemoryList(filters, STATE[tab], tab !== "activity" && tab !== "review")
  const toReview = useReviewCount(filters.store, filters.store === null || quotable.has(filters.store))
  const activity = useActivity({ ...picked, store: filters.store }, tab === "activity")
  const seen = useSeenWriters(list.entries)
  const status = useMemoryStatus(!member).data
  const fields = useFilterFields({ filters, onChange: setFilters, stores, seen })
  const words = useAddDraft(viewer)
  const [added, setAdded] = useSaid(viewer, JSON.stringify([tab, filters, picked]), adding)
  const outcomes = useOutcomes(viewer)
  // An entry deleted for good closes itself, whenever the answer comes and the page is there to see it.
  const deleted = entry !== null && outcomes.some((each) => each.entryId === entry && each.deleted)
  useEffect(() => { if (deleted) closeEntry(entry!) }, [deleted, entry, closeEntry])
  useReturnToRow(entry)
  return {
    ...address, viewer, member, stores, quotable, list, picked, activity, status, fields, words, added, setAdded, read, outcomes, toReview,
    writable: stores.filter(takesEntries),
    addButton: useReturnFocus(adding),
  }
}

type Page = ReturnType<typeof useMemoryPage>

/** Whether "Add" means something here: in one store, whether that one takes entries; across them, whether any does. */
function mayAddHere({ stores, writable, filters, tab }: Page): boolean {
  if (tab !== "entries") return false
  const shown = stores.find((each) => each.id === filters.store)
  return shown ? takesEntries(shown) : writable.length > 0
}

function AddButton({ page, phone }: { page: Page; phone: boolean }) {
  // Kept while the panel is open, even if the store has just closed: the focus comes back to it.
  if (page.tab !== "entries" || (!mayAddHere(page) && !page.adding)) return null
  return (
    <Button ref={page.addButton} className={phone ? "mem-add-touch" : undefined} onClick={page.openAdd}>
      <Plus size={16} aria-hidden />Add
    </Button>
  )
}

function Controls({ page, phone }: { page: Page; phone: boolean }) {
  const props: ToolbarProps = {
    filters: page.filters, onChange: page.setFilters, onQuery: (q) => page.patchFilters({ q }), onTyping: page.setTyping, fields: page.fields,
    total: page.list.total, degraded: page.list.degraded, state: STATE[page.tab],
  }
  return phone ? <PhoneToolbar {...props} action={<AddButton page={page} phone />} /> : <DesktopToolbar {...props} />
}

function Header({ page, phone }: { page: Page; phone: boolean }) {
  const Switcher = phone ? StoreSheetButton : StoreSelect
  return (
    <>
      <header className="mem-head">
        <h1>Memory</h1>
        <Switcher stores={page.stores} store={page.filters.store} unread={page.read.unread} member={!!page.member} onPick={(store) => page.patchFilters({ store })} />
        {!phone && <><span className="mem-grow" /><AddButton page={page} phone={false} /></>}
      </header>
      <MemoryTabs tab={page.tab} onTab={page.setTab} waiting={page.toReview} />
    </>
  )
}

function Section({ page, phone }: { page: Page; phone: boolean }) {
  const { filters, setFilters, entry, openEntry } = page
  if (page.tab === "activity") {
    const showAll = filters.store === null ? null : () => page.patchFilters({ store: null })
    return (
      <ActivityList
        activity={page.activity} filters={page.picked} onFilter={page.patchActivity} onShowAllStores={showAll}
        name={storeNamer(page.stores, page.read.unread)} unread={page.read.unread} onRetryStores={page.read.retry} retryingStores={page.read.retrying}
        member={!!page.member} phone={phone} open={entry} onOpen={openEntry}
        deleted={new Set(page.outcomes.filter((each) => each.deleted).map((each) => each.entryId))}
      />
    )
  }
  if (page.tab === "review") {
    return (
      <Suspense fallback={<LoadingRows label="Loading suggestions…" />}>
        <ReviewTab
          viewer={page.viewer} stores={page.stores} unread={page.read.unread} onRetryStores={page.read.retry} retryingStores={page.read.retrying}
          quotable={page.quotable} store={filters.store} kind={page.suggestion} onKind={page.setSuggestion} phone={phone}
          onShowAllStores={() => page.patchFilters({ store: null })}
        />
      </Suspense>
    )
  }
  const store = page.stores.find((each) => each.id === filters.store)
  return (
    <EntriesList
      controls={<Controls page={page} phone={phone} />} tab={page.tab} list={page.list} filters={filters} onChange={setFilters}
      store={store} onAdd={mayAddHere(page) ? page.openAdd : null} open={entry} onOpen={openEntry}
    />
  )
}

/** Said once the form is closed, and no more than is known. */
const notAdded = (why: string): string => (why === UNCONFIRMED
  ? "Your entry may not have been added. Look in the list before adding it again. Its text is kept in New entry."
  : "Your entry was not added. Its text is kept in New entry.")

function Column({ page, phone }: { page: Page; phone: boolean }) {
  const shown = page.stores.find((each) => each.id === page.filters.store)
  return (
    <div className="mem-col">
      {shown?.private && <PrivateNote store={shown} member={!!page.member} />}
      {(page.tab === "entries" || page.tab === "pinned") && <Degraded status={page.status} degraded={page.list.degraded} />}
      <p className="mem-added" role="status">{page.added && `Added to ${page.added}.`}</p>
      {page.words.draft.failed && !page.adding && <p className="mem-added mem-error" role="alert">{notAdded(page.words.draft.failed)}</p>}
      <Notices viewer={page.viewer} quotable={page.quotable} outcomes={page.outcomes} open={page.entry} onOpen={page.openEntry} />
      <Section page={page} phone={phone} />
    </div>
  )
}

/** What is open over or beside the list, if anything. */
function side(page: Page, phone: boolean): ReactNode {
  if (page.adding) {
    return (
      <AddEntry
        phone={phone} stores={page.writable} current={page.filters.store} draft={page.words.draft} onDraft={page.words.change} onClose={page.closeAdd}
        onSending={page.words.sending} onSent={page.words.added} onAdded={page.setAdded} onRefused={page.words.refused}
        unread={page.read.unread} onRetry={page.read.retry} retrying={page.read.retrying}
      />
    )
  }
  const { entry } = page
  if (entry === null) return null
  return (
    <EntryPanel
      key={entry} id={entry} viewer={page.viewer} member={!!page.member} phone={phone} stores={page.stores} unread={page.read.unread}
      onRetryStores={page.read.retry} retryingStores={page.read.retrying} onClose={() => page.closeEntry(entry)}
    />
  )
}

export default function MemoryPage() {
  const phone = useIsBoardMobile()
  const page = useMemoryPage(phone)
  const open = side(page, phone)
  // On a phone what is open is a view of its own, pushed over the list, which keeps its place underneath.
  const pushed = phone && open !== null
  return (
    <PageLayout hideMobileTabBar={pushed}>
      <div className="mem" data-phone={phone || undefined}>
        <div className="mem-base" hidden={pushed}>
          {page.member && <Link to="/" className="mem-up"><ArrowLeft size={16} aria-hidden /><span>Your boards</span></Link>}
          <Header page={page} phone={phone} />
          <div className={`mem-body ${open && !phone ? "has-side" : ""}`}>
            <Column page={page} phone={phone} />
            {!phone && open}
          </div>
        </div>
        {phone && open}
      </div>
    </PageLayout>
  )
}
