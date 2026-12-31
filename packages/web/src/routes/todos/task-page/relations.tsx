import { useMemo, useRef, useState } from "react"
import { Plus, X } from "@/components/ui/icon"
import type { WorkItemRelationKindWire, WorkItemRelationWire } from "@/lib/api"
import { heldBy, NO_ORDERS, type AfterOrderWire, type OrderDraft, type OrdersWire } from "@/lib/orders"
import { HeldChoices } from "@/routes/calendar/orders/held-choices"
import { useFocusAfter } from "@/routes/calendar/orders/use-focus-after"
import { StatusCircle } from "../state-glyph"
import { AfterRow, AsideAction, BeforeRow, heldChooser, linkNote, ROW, ROW_CONTROL, ROW_ENTITY, ROW_LABEL, RowLine, type Act } from "./order-rows"
import { AddForm } from "./relation-add"
import { useIsTaskMobile } from "./use-task-mobile"
import type { TodoOrders } from "./use-todo-orders"

/* The relations section (design-doc §7.2.9, mock task-detail.html): inset rows
 * — kind label (Blocks in orange, the one tinted kind: it gates others' work)
 * + item pill (status disc + mono ID + title), × to remove, and an add row that
 * grows a kind picker + item search. Four visible kinds over three wire kinds:
 * "Blocked by" is an incoming `blocks` edge, so adding one writes the edge on
 * the OTHER item. A Todo with no relations draws nothing until one is being
 * added; without `editing` the section only reads. With the calendar on, the
 * order it has there is among them (order-rows.tsx). */

export type RelationDisplayKind = "blocks" | "blocked-by" | "relates" | "duplicates"

export function relationDisplayLabel(relation: WorkItemRelationWire): string {
  if (relation.kind === "blocks") return relation.direction === "out" ? "Blocks" : "Blocked by"
  if (relation.kind === "duplicates") return relation.direction === "out" ? "Duplicates" : "Duplicated by"
  return "Relates to"
}

export interface RelationEditing {
  /** 0 while no relation is being added; each further request to add one raises it, and the search takes focus. */
  addRequest: number
  onStartAdd: () => void
  onCancelAdd: () => void
  /** (srcId, kind, dstId) — "blocked by" callers swap src/dst before the wire. Absent, with `onRemove`, for one who may not link. */
  onAdd?: (srcId: string, kind: WorkItemRelationKindWire, dstId: string) => void
  onRemove?: (relation: WorkItemRelationWire) => void
}

export interface RelationOrders {
  todo: TodoOrders
  /** A change made on a row, rather than in a form that says why it was refused itself. */
  fail: (error: unknown) => void
  /** "Cancel this one too", for who may; `blocked` says why it cannot be yet. */
  cancel?: { run: () => void; blocked?: string }
}

const linkedTo = (relation: WorkItemRelationWire): string | undefined =>
  (relation.kind === "blocks" && relation.direction === "in" ? relation.other.id : undefined)

/** The orders split by where they show: what a "Blocked by" row says of its link, and the rows of their own. */
function arrange(orders: OrdersWire, relations: readonly WorkItemRelationWire[]) {
  const linked = new Set(relations.map(linkedTo))
  const links = new Map<string, AfterOrderWire>()
  const after: AfterOrderWire[] = []
  for (const entry of orders.after) {
    if (entry.kind === "blocked_by" && entry.earlier && linked.has(entry.earlier.id)) links.set(entry.earlier.id, entry)
    else after.push(entry)
  }
  // A link the other way is already a "Blocks" row.
  return { links, after, before: orders.before.filter((entry) => entry.kind !== "blocked_by") }
}

const rowKey = (entry: AfterOrderWire): string => entry.earlier?.id ?? entry.id

/** The order rows' changes, and where each leaves the focus. */
function useOrderActions(section: React.RefObject<HTMLElement | null>, orders: RelationOrders | undefined) {
  const focusOn = useFocusAfter(section, '[data-testid="relation-add"]')
  // Once a row has been removed here the section stays, so the focus has somewhere to go when it was the last.
  const [kept, setKept] = useState(false)
  const change = (drafts: OrderDraft[], then: () => void) => void orders?.todo.apply?.(drafts).then(then).catch(orders.fail)
  return {
    kept,
    focusOn,
    act: ((entry, drafts) => change(drafts, () => focusOn(rowKey(entry)))) satisfies Act,
    remove(rows: readonly AfterOrderWire[], index: number) {
      const next = rows[index + 1] ?? rows[index - 1]
      change([{ do: "remove", order: rows[index].id }], () => {
        setKept(true)
        focusOn(next ? rowKey(next) : null)
      })
    },
  }
}

/** The held card goes once it is answered, so the focus moves to the row the answer left. */
function Held({ id, orders, focusOn }: { id: string; orders: RelationOrders; focusOn: (row: string | null) => void }) {
  const sheet = useIsTaskMobile()
  const held = heldBy(orders.todo.orders)
  const write = orders.todo.apply
  if (!write || !orders.todo.orders.held || held.length === 0) return null
  const apply = async (drafts: OrderDraft[]) => {
    await write(drafts)
    const [first] = drafts
    focusOn(first.do === "replace" ? first.end.id : rowKey(held[0]))
  }
  const { cancel } = orders
  const drop = cancel && {
    label: "Cancel this one too",
    blocked: cancel.blocked,
    run: () => {
      cancel.run()
      // To the add control: on a row the first button removes, and one more press of Enter would.
      focusOn(null)
    },
  }
  return <HeldChoices held={held} later="todo" exclude={new Set([id])} sheet={sheet} apply={apply} drop={drop} />
}

export function RelationsSection({
  id,
  relations,
  editing,
  orders,
}: {
  id: string
  relations: WorkItemRelationWire[]
  editing?: RelationEditing
  /** Absent with the calendar off, and for who may not change this Todo's schedule. */
  orders?: RelationOrders
}) {
  const rows = useMemo(
    () => [...relations].sort((a, b) => relationDisplayLabel(a).localeCompare(relationDisplayLabel(b))),
    [relations],
  )
  const section = useRef<HTMLElement>(null)
  const actions = useOrderActions(section, orders)
  const { links, after, before } = arrange(orders?.todo.orders ?? NO_ORDERS, relations)
  const empty = rows.length + after.length + before.length === 0

  if (empty && !isAdding(editing) && !actions.kept) return null

  return (
    <section ref={section} data-testid="task-relations">
      <SectionKicker />
      {orders && <Held id={id} orders={orders} focusOn={actions.focusOn} />}
      {rows.map((relation) => (
        <RelationRow
          key={`${relation.kind}-${relation.direction}-${relation.other.id}`} relation={relation} onRemove={editing?.onRemove}
          order={links.get(linkedTo(relation) ?? "")} todo={orders?.todo} act={actions.act}
        />
      ))}
      {orders && after.map((entry, index) => <AfterRow key={entry.id} entry={entry} todo={orders.todo} act={actions.act} onRemove={() => actions.remove(after, index)} />)}
      {before.map((entry) => <BeforeRow key={`before-${entry.id}`} entry={entry} />)}
      {editing && <AddControl id={id} editing={editing} todo={orders?.todo} onAdded={actions.focusOn} />}
    </section>
  )
}

const isAdding = (editing: RelationEditing | undefined): boolean => !!editing && editing.addRequest > 0

function AddControl({ id, editing, todo, onAdded }: { id: string; editing: RelationEditing; todo?: TodoOrders; onAdded: (earlier: string) => void }) {
  return isAdding(editing) ? <AddForm id={id} editing={editing} todo={todo} onAdded={onAdded} /> : <AddRow onClick={editing.onStartAdd} />
}

/** What a link's row says of the calendar, and the order it may set aside there: none for who may only read. */
function onCalendar(order: AfterOrderWire | undefined, todo: TodoOrders | undefined) {
  if (!order || !todo) return { note: null, aside: undefined }
  return { note: linkNote(order, heldChooser(todo)), aside: todo.apply ? order : undefined }
}

function RelationRow({ relation, onRemove, order, todo, act }: {
  relation: WorkItemRelationWire
  onRemove?: (relation: WorkItemRelationWire) => void
  /** What the calendar makes of a "Blocked by" link. */
  order?: AfterOrderWire
  /** Present wherever `order` is. */
  todo?: TodoOrders
  act: Act
}) {
  const label = relationDisplayLabel(relation)
  const { note, aside } = onCalendar(order, todo)
  return (
    <div data-testid={`relation-row-${relation.other.id}`} data-order-row={linkedTo(relation)} className={ROW}>
      <span className={`${ROW_LABEL} ${label === "Blocks" ? "text-[var(--system-orange)]" : "text-[var(--text-tertiary)]"}`}>
        {label}
      </span>
      <span className={ROW_ENTITY}>
        <span className="flex min-w-0 items-center gap-[7px]">
          <StatusCircle status={relation.other.status} size={16} />
          <span
            className="whitespace-nowrap text-[11px] text-[var(--text-tertiary)]"
            style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}
          >
            {relation.other.id}
          </span>
          <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">{relation.other.title}</span>
        </span>
        {note && <RowLine>{note}</RowLine>}
      </span>
      {(aside || onRemove) && (
        <span className="ml-auto flex flex-none items-center gap-1">
          {aside && <AsideAction entry={aside} label={label} act={act} />}
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${label} ${relation.other.id}`}
              data-testid={`relation-remove-${relation.other.id}`}
              onClick={() => onRemove(relation)}
              className={`focus-outline grid size-6 flex-none place-items-center rounded-md text-[var(--text-quaternary)] outline-none hover:text-[var(--text-secondary)] pointer-coarse:size-11 ${ROW_CONTROL}`}
            >
              <X size={12} aria-hidden />
            </button>
          )}
        </span>
      )}
    </div>
  )
}

function SectionKicker() {
  return (
    <div
      className="mb-3 mt-8 text-[11px] font-semibold uppercase tracking-[.15em] text-[var(--text-secondary)]"
      style={{ fontFamily: "var(--font-code)" }}
    >
      Relations
    </div>
  )
}

function AddRow({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid="relation-add"
      onClick={onClick}
      className="focus-outline -mx-2.5 flex min-h-9 w-[calc(100%+20px)] items-center rounded-[10px] px-2.5 text-left text-[13.5px] font-medium text-[var(--text-quaternary)] outline-none transition-colors hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)]"
    >
      <Plus size={12} aria-hidden className="mr-4" />
      Add relation
    </button>
  )
}
