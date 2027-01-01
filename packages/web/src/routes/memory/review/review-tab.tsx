/* The Review tab (specs/017-memory-stores, Story 7): suggested moves, entries that look personal and duplicate deposits,
 * decided one at a time or many at once. Loaded when it is opened. */
import { useEffect, useRef, useState, type RefObject } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { AlertTriangle, Check, X } from "@/components/ui/icon"
import { ApiError } from "@/lib/api"
import type { MemorySuggestionWire, MemoryStoreWire, SuggestionKind } from "@/lib/memory-api"
import { EmptyState, LoadingRows, More } from "../entry-list"
import { storeNamer, type NameStore } from "../history"
import { SUGGESTION_KINDS } from "../review-counts"
import { StoresUnread } from "../stores-unread"
import { useKeptFocus } from "../use-kept-focus"
import { ChangeStores } from "./change-store"
import { ConfirmOut } from "./confirm-out"
import { GoneRow, SuggestionRow } from "./row"
import { clearReview, readReview, useReview, writeReview, type Ask, type Held, type Miss, type Result } from "./state"
import { useDecide, useReviewList, type Sent } from "./use-review"
import { detail, headline, KIND_LABEL, MAX_DECISIONS, pinWords, plan, type Verb } from "./words"
import "./review.css"

export interface ReviewTabProps {
  viewer: string
  stores: readonly MemoryStoreWire[]
  unread: "loading" | "failed" | null
  onRetryStores: () => void
  retryingStores: boolean
  /** The stores whose entries may be quoted from what the tab kept. */
  quotable: ReadonlySet<string>
  store: string | null
  kind: SuggestionKind | null
  onKind: (kind: SuggestionKind | null) => void
  onShowAllStores: () => void
  phone: boolean
}

/** Where the focus should go once the thing that held it has gone. */
type Landing = { row: string; index: number } | "said"

const itemsIn = (list: HTMLElement | null) => [...(list?.querySelectorAll<HTMLElement>("[data-suggestion]") ?? [])]

function focusOn(element: HTMLElement | null): void {
  if (!element) return
  if (element.tabIndex < 0 && !element.matches("button, input")) {
    element.tabIndex = -1
    element.addEventListener("blur", () => element.removeAttribute("tabindex"), { once: true })
  }
  element.focus()
}

/** The row that took the place of one that went, or the list where none did. */
function rowAt(list: HTMLElement | null, index: number): HTMLElement | null {
  const items = itemsIn(list)
  const next = items[Math.min(index, items.length - 1)]
  return next ? next.querySelector<HTMLElement>("input, button") ?? next : list
}

interface LandingIn {
  rows: readonly MemorySuggestionWire[]
  held: Held
  pending: boolean
  chosen: number
  list: RefObject<HTMLDivElement | null>
  said: RefObject<HTMLDivElement | null>
}

function useLanding({ rows, held, pending, chosen, list, said }: LandingIn) {
  const wanted = useRef<Landing | null>(null)
  useEffect(() => {
    const want = wanted.current
    if (!want || held.ask || !settled(want, { rows, held, pending, chosen })) return
    wanted.current = null
    if (document.activeElement !== null && document.activeElement !== document.body) return
    if (want === "said") focusOn(said.current)
    // Not where the row is still there: it kept what it had.
    else if (!rows.some((row) => row.id === want.row)) focusOn(rowAt(list.current, want.index))
  })
  return wanted
}

/**
 * Whether what was asked is on screen. A row is taken out while its request is still counted as on its way, and one that
 * was not decided says so. The bulk buttons go when the selection does, which is after the answer.
 */
function settled(want: Landing, { rows, held, pending, chosen }: Omit<LandingIn, "list" | "said">): boolean {
  if (want === "said") return !pending && held.result !== null && (chosen === 0 || held.result.failed !== undefined)
  return !rows.some((row) => row.id === want.row) || (!pending && held.misses.some((miss) => miss.suggestion.id === want.row))
}

function useSelection(selectable: readonly MemorySuggestionWire[]) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
  const chosen = selectable.filter((row) => ids.has(row.id))
  const most = selectable.slice(0, MAX_DECISIONS)
  return {
    chosen,
    most: most.length,
    all: most.length > 0 && chosen.length === most.length,
    full: chosen.length >= MAX_DECISIONS,
    has: (id: string) => ids.has(id),
    toggle: (id: string) => setIds((now) => {
      const next = new Set(now)
      if (!next.delete(id)) next.add(id)
      return next
    }),
    toggleAll: () => setIds(chosen.length === most.length ? new Set() : new Set(most.map((row) => row.id))),
    drop: (gone: readonly string[]) => setIds((now) => new Set([...now].filter((id) => !gone.includes(id)))),
    clear: () => setIds(new Set()),
  }
}

type Selection = ReturnType<typeof useSelection>

/** A change of store or kind starts afresh; leaving the tab puts away what has been said and needs nothing more. */
function useAfresh(viewer: string, asked: string, selection: Selection): void {
  const was = useRef(asked)
  useEffect(() => {
    if (was.current === asked) return
    was.current = asked
    selection.clear()
    clearReview(viewer)
  }, [viewer, asked, selection])
  useEffect(() => () => {
    const { result, misses, ask } = readReview(viewer)
    // A question is not kept: who would read it may be others by the time the tab is opened again.
    if (ask) writeReview(viewer, { ask: null })
    if (result && !result.failed && !misses.length) clearReview(viewer)
  }, [viewer])
}

/** The rows the list no longer has, where it would have shown them: the tab may have been left, and another store picked. */
const keptRows = (misses: readonly Miss[], { quotable, store, kind }: ReviewTabProps): Miss[] =>
  misses.filter(({ code, suggestion }) => code === "stale" && quotable.has(suggestion.entry.store)
    && (store === null || suggestion.entry.store === store) && (kind === null || suggestion.kind === kind))

/** What the tab holds of the last decisions, without a question that another opening of it asked. */
function useHeld(viewer: string) {
  const held = useReview(viewer)
  const [by] = useState(() => Symbol("review tab"))
  return { by, held: held.ask && held.ask.by !== by ? { ...held, ask: null } : held }
}

interface DecidingIn extends Omit<LandingIn, "chosen"> {
  viewer: string
  by: symbol
  selection: Selection
  send: ReturnType<typeof useDecide>["send"]
}

/** What the buttons do. */
function useDeciding({ viewer, by, selection, send, ...seen }: DecidingIn) {
  const { rows, held, pending, list: box, said } = seen
  const landing = useLanding({ rows, held, pending, chosen: selection.chosen.length, list: box, said })
  const placeOf = (id: string) => itemsIn(box.current).findIndex((item) => item.dataset.suggestion === id)
  const planned = (verb: Verb, asked: readonly MemorySuggestionWire[], target?: string): Sent =>
    ({ ...plan(verb, asked, target), listed: itemsIn(box.current).map((item) => item.dataset.suggestion!), by })
  const run = (made: Sent, yes?: boolean) => {
    // What was said of these last time is not what will be said now.
    if (!pending) writeReview(viewer, { misses: held.misses.filter((miss) => !made.of.includes(miss.suggestion.id)) })
    void send(made, yes)?.then((answered) => { if (answered) selection.drop(made.of) })
  }
  return {
    decideOne: (row: MemorySuggestionWire, verb: Verb, target?: string) => {
      landing.current = { row: row.id, index: placeOf(row.id) }
      run(planned(verb, [row], target))
    },
    decideMany: (verb: Verb, target?: string) => {
      if (pending) return
      landing.current = "said"
      run(planned(verb, selection.chosen, target))
    },
    yes: ({ readers: _readers, otherReaders: _others, changed: _changed, ...made }: Ask) => run(made, true),
    no: () => {
      landing.current = null
      writeReview(viewer, { ask: null })
    },
    dismiss: () => {
      clearReview(viewer)
      // The button that asked goes with what it dismissed.
      focusOn(box.current)
    },
    dismissRow: (miss: Miss) => {
      landing.current = { row: miss.suggestion.id, index: placeOf(miss.suggestion.id) }
      writeReview(viewer, { misses: held.misses.filter((each) => each !== miss) })
    },
  }
}

/** Whether "Move … to" is open. It closes with the last of what it was opened for, or the next tick would open it again. */
function useChoosing(picked: number) {
  const [choosing, setChoosing] = useState(false)
  useEffect(() => { if (picked === 0) setChoosing(false) }, [picked])
  return { choosing, setChoosing }
}

function useReviewTab(props: ReviewTabProps) {
  const { viewer, stores, unread, store, kind } = props
  const list = useReviewList(store, kind)
  const { by, held } = useHeld(viewer)
  const { pending, send } = useDecide(viewer)
  const ready = unread === null
  const readOnly = new Set(stores.filter((each) => each.role === "viewer").map((each) => each.id))
  const selection = useSelection(ready ? list.rows.filter((row) => !readOnly.has(row.entry.store)) : [])
  useAfresh(viewer, JSON.stringify([store, kind]), selection)
  const box = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLDivElement>(null)
  const deciding = useDeciding({ viewer, by, selection, send, rows: list.rows, held, pending, list: box, said })
  return {
    ...props, ...deciding, ...useChoosing(selection.chosen.length), list, held, pending, ready, selection, box, said,
    gone: keptRows(held.misses, props), name: storeNamer(stores, unread),
  }
}

type Tab = ReturnType<typeof useReviewTab>

function words(result: Result, name: NameStore) {
  if (result.failed) return { strong: result.failed, rest: "", tone: "warning" as const }
  const tally = { ...result, target: result.target === undefined ? undefined : name(result.target) }
  return { strong: headline(tally), rest: detail(tally), tone: result.missed ? "warning" as const : "plain" as const }
}

/** What came of the last decisions. The region is there before anything is in it, so that it is read out. */
function Said({ tab }: { tab: Tab }) {
  const { result } = tab.held
  const said = result && words(result, tab.name)
  return (
    <div ref={tab.said} role="status" className="mem-said">
      {said && (
        <div className={`mem-note ${said.tone === "warning" ? "mem-note--warning" : ""}`}>
          {said.tone === "warning" ? <AlertTriangle size={16} aria-hidden /> : <Check size={16} aria-hidden />}
          <p><strong>{said.strong}</strong> {said.rest}</p>
          <button type="button" className="mem-said__x" aria-label="Dismiss" onClick={tab.dismiss}><X size={14} aria-hidden /></button>
        </div>
      )}
    </div>
  )
}

function KindFilter({ tab }: { tab: Tab }) {
  const { counts } = tab.list
  const all = SUGGESTION_KINDS.reduce((sum, kind) => sum + counts[kind], 0)
  const options = [{ kind: null, label: "All", count: all }, ...SUGGESTION_KINDS.map((kind) => ({ kind, label: KIND_LABEL[kind], count: counts[kind] }))]
  return (
    <div className="mem-rf">
      <div className="mem-seg" role="group" aria-label="Suggestion type">
        {options.map((option) => (
          <button key={option.label} type="button" aria-pressed={option.kind === tab.kind} onClick={() => tab.onKind(option.kind)}>
            {option.label} <span className="mem-rf__n">{option.count.toLocaleString("en-GB")}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

const number = (count: number): string => count.toLocaleString("en-GB")

/** The words say what "all" is: what is loaded, and no more. */
function allWords({ selection, list }: Tab): string {
  if (selection.most === MAX_DECISIONS) return `Select the first ${number(MAX_DECISIONS)}`
  return `Select all ${number(selection.most)}${list.hasMore ? " loaded" : ""}`
}

function chosenWords({ selection, list }: Tab): string {
  const count = number(selection.chosen.length)
  return list.hasMore ? `${count} selected of those loaded` : `${count} selected`
}

function skipWords(rows: readonly MemorySuggestionWire[]): string {
  const without = rows.filter((row) => row.kind !== "duplicate" && row.target === null).length
  return without ? `Accept skips ${number(without)} with no store` : ""
}

function BulkActions({ tab }: { tab: Tab }) {
  const { selection, pending, phone, decideMany, setChoosing } = tab
  const busy = pending || undefined
  const movable = selection.chosen.some((row) => row.kind !== "duplicate")
  return (
    <div className="mem-bulk__a">
      <Button aria-disabled={busy} onClick={() => decideMany("accept")}><Check size={16} aria-hidden />Accept</Button>
      <Button variant="secondary" aria-haspopup="dialog" aria-disabled={pending || !movable || undefined} onClick={() => { if (!pending && movable) setChoosing(true) }}>
        {phone ? "Change…" : "Change destination…"}
      </Button>
      <Button variant="secondary" aria-disabled={busy} onClick={() => decideMany("reject")}><X size={16} aria-hidden />Reject</Button>
    </div>
  )
}

function BulkBar({ tab }: { tab: Tab }) {
  const { selection } = tab
  const box = useRef<HTMLInputElement>(null)
  const count = selection.chosen.length
  const some = count > 0 && !selection.all
  useEffect(() => { if (box.current) box.current.indeterminate = some })
  if (selection.most === 0) return null
  return (
    <div className="mem-bulk" role="group" aria-label="Selected suggestions" data-some={count > 0 || undefined}>
      <label className="mem-bulk__all">
        <span className="mem-sug__pick"><Checkbox ref={box} checked={selection.all} onChange={selection.toggleAll} aria-label={allWords(tab)} /></span>
        {count === 0 && <span aria-hidden>{allWords(tab)}</span>}
      </label>
      <p className="mem-bulk__n" role="status">
        {count > 0 && (
          <>
            <strong>{chosenWords(tab)}</strong><span>{skipWords(selection.chosen)}</span>
            <span>{pinWords(selection.chosen.filter((row) => row.kind !== "duplicate"), count)}</span>
          </>
        )}
      </p>
      {count > 0 && <BulkActions tab={tab} />}
    </div>
  )
}

function Nothing({ kind }: { kind: SuggestionKind | null }) {
  const title = kind === null ? "Nothing to review" : { move: "No suggested moves", personal: "Nothing that looks personal", duplicate: "No duplicate deposits" }[kind]
  return <EmptyState title={title}>Suggested moves, entries that look personal and deposits that repeat an older entry are listed here.</EmptyState>
}

function Failed({ tab }: { tab: Tab }) {
  const { list } = tab
  if (list.error instanceof ApiError && list.error.code === "store_not_available") {
    return (
      <EmptyState title="That store is not available to you" action={<Button variant="secondary" onClick={tab.onShowAllStores}>Show all stores</Button>}>
        It may have been closed to you, or it may not exist.
      </EmptyState>
    )
  }
  const retry = (
    <Button variant="secondary" aria-disabled={list.retrying || undefined} onClick={() => { if (!list.retrying) list.retry() }}>
      {list.retrying ? "Trying again…" : "Try again"}
    </Button>
  )
  return <EmptyState title="Review could not be read" action={retry}>The gateway did not answer. It may be restarting.</EmptyState>
}

type Item = { row: MemorySuggestionWire } | { miss: Miss }

const idOf = (item: Item): string => ("row" in item ? item.row.id : item.miss.suggestion.id)

/** The rows listed, with each one kept by the tab where it stood. */
function inPlace(rows: readonly MemorySuggestionWire[], gone: readonly Miss[]): Item[] {
  const kept = new Set(gone.map((miss) => miss.suggestion.id))
  const items: Item[] = rows.filter((row) => !kept.has(row.id)).map((row) => ({ row }))
  // The higher first: a kept row may stand under another.
  for (const miss of [...gone].sort((a, b) => a.above.length - b.above.length)) {
    const above = new Set(miss.above)
    items.splice(items.findLastIndex((item) => above.has(idOf(item))) + 1, 0, { miss })
  }
  return items
}

function Contents({ tab }: { tab: Tab }) {
  const { list, gone, held, stores, name, selection, phone, pending, ready } = tab
  const box = tab.box
  const arrived = (first: number) => rowAt(box.current, first + gone.length)
  const items = inPlace(list.rows, gone)
  const total = tab.kind ? list.counts[tab.kind] : SUGGESTION_KINDS.reduce((sum, kind) => sum + list.counts[kind], 0)
  if (items.length === 0) {
    if (list.error) return <Failed tab={tab} />
    // Every row loaded can be decided while more wait: that is not "nothing" until the next read says so.
    const coming = list.isPending || list.hasMore || (list.retrying && total > 0)
    return coming ? <LoadingRows label="Loading suggestions…" /> : <Nothing kind={tab.kind} />
  }
  return (
    <>
      <ul className="mem-sugs">
        {items.map((item) => ("miss" in item ? (
          <GoneRow key={idOf(item)} miss={item.miss} stores={stores} name={name} onDismiss={() => tab.dismissRow(item.miss)} />
        ) : (
          <SuggestionRow
            key={item.row.id} row={item.row} stores={stores} name={name} miss={held.misses.find((miss) => miss.suggestion.id === item.row.id)}
            ready={ready} selected={selection.has(item.row.id)} full={selection.full} phone={phone} pending={pending}
            onSelect={() => selection.toggle(item.row.id)} onDecide={(verb, target) => tab.decideOne(item.row, verb, target)}
          />
        )))}
      </ul>
      <More {...list} shown={list.rows.length} total={total} arrived={arrived} />
    </>
  )
}

export default function ReviewTab(props: ReviewTabProps) {
  const tab = useReviewTab(props)
  // After the landing above, which has the first say on where the focus goes.
  const kept = useKeptFocus<HTMLDivElement>()
  const { held, phone, stores, selection } = tab
  const bulk = <BulkBar tab={tab} />
  return (
    <>
      <Said tab={tab} />
      <KindFilter tab={tab} />
      {props.unread === "failed" && <StoresUnread retrying={props.retryingStores} onRetry={props.onRetryStores} />}
      {!phone && bulk}
      <div
        onFocus={kept.onFocus} onBlur={kept.onBlur} className="mem-list" data-scrollable
        ref={(node) => { kept.ref.current = node; tab.box.current = node }}
      >
        <Contents tab={tab} />
      </div>
      {phone && bulk}
      {tab.choosing && selection.chosen.length > 0 && (
        <ChangeStores
          rows={selection.chosen} stores={stores} phone={phone} onClose={() => tab.setChoosing(false)}
          onMove={(store) => { tab.setChoosing(false); tab.decideMany("change", store) }}
        />
      )}
      {held.ask && <ConfirmOut ask={held.ask} name={tab.name} phone={phone} moving={tab.pending} onYes={() => tab.yes(held.ask!)} onClose={tab.no} />}
    </>
  )
}
