import { useRef, useState } from "react"
import { Plus, X } from "@/components/ui/icon"
import type { SeriesWire } from "@/lib/calendar-api"
import {
  BEFORE_WORDS, beforeNote, canSetAside, draftCount, draftedRows, draftRemove, draftSetAside, endName, heldBy, KIND_WORDS, stateNote,
  type OrderDraft, type OrderEnd, type OrderKind, type OrderRow,
} from "@/lib/orders"
import { RailKicker } from "@/routes/todos/task-page/rail-rows"
import { useSeries } from "../use-series"
import { RowNote, ValueRow, type RowState } from "../series/series-rows"
import { EarlierList } from "./earlier-list"
import { HeldChoices } from "./held-choices"
import { KindChoice } from "./kind-choice"
import { OrderEndName } from "./order-end"
import { useFocusAfter } from "./use-focus-after"

/* A repeat's orders in its editor. Nothing is sent from here: each change is held in the form, and Save sends them with the rest. */

export interface SeriesOrderGroupProps {
  /** There already, with the orders it has; none for a new one. */
  series: SeriesWire | undefined
  drafts: readonly OrderDraft[]
  change: (drafts: OrderDraft[]) => void
  owner: string | undefined
  /** It starts an agent, so takes no time and can have no order. */
  startsAgent: boolean
  /** The Todos it has made, which it cannot come after. */
  own: ReadonlySet<string>
  row: (id: string) => RowState
  /** "End the repeat", asked as Delete is; absent for one that does not exist yet. */
  onEnd?: () => void
}

const QUIET = "focus-outline rounded-md px-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)] min-h-6 pointer-coarse:min-h-11"

/** One order in the rail, which is narrow: what kind, then the one it names, then why it does not count. */
function RailOrder({ label, end, note, children }: { label: string; end: OrderEnd | null; note: string | null; children?: React.ReactNode }) {
  return (
    <div className="py-1">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="text-[11.5px] text-[var(--text-tertiary)]">{label}</span>
        <span className="flex items-center gap-1">{children}</span>
      </div>
      <div className="flex min-w-0 text-[13px]"><OrderEndName end={end} /></div>
      {note && <p className="text-[11.5px] leading-snug text-[var(--text-tertiary)]">{note}</p>}
    </div>
  )
}

const rowKey = (row: OrderRow): string => row.earlier?.id ?? row.id

function SetRow({ row, drafts, change, onRemove }: { row: OrderRow; drafts: readonly OrderDraft[]; change: (drafts: OrderDraft[], row: OrderRow) => void; onRemove: () => void }) {
  const named = `${KIND_WORDS[row.kind]} ${endName(row.earlier)}`
  return (
    <div data-order-row={rowKey(row)} data-testid={`series-order-${row.id}`}>
      <RailOrder label={KIND_WORDS[row.kind]} end={row.earlier} note={stateNote(row.state)}>
        {canSetAside(row.state) && !row.added && (
          <button type="button" className={QUIET} aria-label={`Set aside ${named}`} onClick={() => change(draftSetAside(drafts, row), row)}>Set aside</button>
        )}
        {row.state === "set_aside" && (
          <button type="button" className={QUIET} aria-label={`Count ${named} again`} onClick={() => change(draftCount(drafts, row), row)}>Count again</button>
        )}
        <button
          type="button" aria-label={`Remove ${named}`} onClick={onRemove}
          className="focus-outline grid size-6 flex-none place-items-center rounded-md text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:size-11"
        >
          <X size={12} aria-hidden />
        </button>
      </RailOrder>
    </div>
  )
}

/** The repeats of this calendar that one can come after: not itself, one that starts an agent, or one whose title is not the reader's. */
function useRepeats(owner: string | undefined, self: string | undefined): OrderEnd[] {
  const { data } = useSeries(owner)
  return (data ?? [])
    .filter((one) => one.id !== self && !one.private && one.template.autoStart !== true)
    .map((one) => ({ type: "series", id: one.id, title: one.template.title }))
}

function AddOrder({ row, repeats, exclude, onAdd }: { row: RowState; repeats: readonly OrderEnd[]; exclude: ReadonlySet<string>; onAdd: (kind: OrderKind, end: OrderEnd) => void }) {
  const [kind, setKind] = useState<OrderKind>("after")
  return (
    <ValueRow
      {...row} quiet label="Add order" name="Add order" autoFocusFirst={false}
      picker={(
        <>
          <KindChoice kind={kind} later="series" sheet={row.mobile} onChange={setKind} />
          <EarlierList repeats={repeats} exclude={exclude} sheet={row.mobile} onPick={(end) => onAdd(kind, end)} />
        </>
      )}
    >
      <Plus size={13} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
      Add order
    </ValueRow>
  )
}

/** The rows as they will be once saved, and what is done to them here, each leaving the focus on what is left. */
function useOrderRows({ series, drafts, change, startsAgent }: SeriesOrderGroupProps, group: React.RefObject<HTMLDivElement | null>, add: RowState) {
  const focusOn = useFocusAfter(group, '[data-testid="series-order-add"]')
  // Kept in the form, so that switching "starts an agent" off again brings them back.
  const drafted = draftedRows(series?.orders?.after ?? [], drafts)
  const rows = startsAgent ? drafted.filter((one) => !one.added) : drafted
  return {
    rows,
    before: series?.orders?.before ?? [],
    add(kind: OrderKind, end: OrderEnd) {
      change([...drafts, { do: "set", kind, end }])
      add.onOpenChange(false)
      focusOn(end.id)
    },
    remove(index: number) {
      const next = rows[index + 1] ?? rows[index - 1]
      change(draftRemove(drafts, rows[index]))
      focusOn(next ? rowKey(next) : null)
    },
    // The button pressed gives way to the other one, which takes the focus.
    change(next: OrderDraft[], one: OrderRow) {
      change(next)
      focusOn(rowKey(one))
    },
    choose(chosen: OrderDraft[]) {
      change([...drafts, ...chosen])
      focusOn(null)
    },
  }
}

export function SeriesOrderGroup(props: SeriesOrderGroupProps) {
  const { series, drafts, owner, startsAgent, own, row, onEnd } = props
  const group = useRef<HTMLDivElement>(null)
  const add = row("order-add")
  const order = useOrderRows(props, group, add)
  const repeats = useRepeats(owner, series?.id)
  // One that starts an agent takes no time, so there is nothing to choose of it.
  const held = startsAgent ? [] : heldBy({ after: order.rows, before: [], held: true })
  const exclude = new Set([...own, ...(series ? [series.id] : [])])
  // One already named is changed by its row, not added again.
  const named = order.rows.flatMap((one) => (one.earlier ? one.earlier.id : []))
  return (
    <>
      <RailKicker later>Order</RailKicker>
      <div ref={group} data-testid="series-order-group">
        {held.length > 0 && <HeldChoices held={held} later="series" exclude={exclude} sheet={add.mobile} apply={order.choose} drop={onEnd && { label: "End the repeat", run: onEnd }} />}
        {order.rows.map((one, index) => <SetRow key={one.id} row={one} drafts={drafts} change={order.change} onRemove={() => order.remove(index)} />)}
        {order.before.map((one) => <RailOrder key={`before-${one.id}`} label={BEFORE_WORDS} end={one.later} note={beforeNote(one.state, one.later)} />)}
        {startsAgent
          ? <RowNote testId="series-order-none">A repeat that starts an agent takes no time, so it has no order.</RowNote>
          : <AddOrder row={add} repeats={repeats} exclude={new Set([...exclude, ...named])} onAdd={order.add} />}
      </div>
    </>
  )
}
