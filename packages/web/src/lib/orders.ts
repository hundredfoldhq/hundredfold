import { patch } from "./api"
import type { SeriesWire } from "./calendar-api"
import { patchTodoSchedule } from "./todo-schedule-api"

/* The order between Todos on the calendar, as the gateway tells it and takes it (specs/024-calendar-order/contracts/http.md).
 * It has no page's details in it: a Todo's page, a repeat's editor and the calendar all say an order in these words. */

/** "Comes after" and "Must come after", which a person sets. */
export type OrderKind = "after" | "must_after"
/** Those two, and a "Blocked by" link, which the calendar keeps to as well. */
export type OrderEdgeKind = OrderKind | "blocked_by"

/** Whether an order counts, and why not where it does not (data-model.md). */
export type OrderState =
  | "gone" | "set_aside" | "takes_no_time" | "above_or_below" | "done" | "before_orders" | "not_planned" | "held" | "cancelled"
  | "loop" | "counts"

export type OrderEnd =
  | { type: "todo"; id: string; title: string; status: string }
  | { type: "series"; id: string; title: string }

interface OrderEntry {
  /** What names it in a request, whether or not its earlier one is told. */
  id: string
  kind: OrderEdgeKind
  state: OrderState
  /** On a day's Todo, an order of its repeat: it is changed there. */
  from?: "series"
}

/** What this one comes after. `earlier` is null for one the reader may not open. */
export type AfterOrderWire = OrderEntry & { earlier: OrderEnd | null }
/** What comes after this one. */
export type BeforeOrderWire = OrderEntry & { later: OrderEnd }

export interface OrdersWire {
  after: AfterOrderWire[]
  before: BeforeOrderWire[]
  /** It is open and waits for one that was cancelled, and a person is to choose. */
  held: boolean
}

export const NO_ORDERS: OrdersWire = { after: [], before: [], held: false }

/** One change to what a Todo or a repeat comes after. */
export type OrderOp =
  | { do: "set"; earlier: string; kind: OrderKind }
  | { do: "remove" | "set_aside" | "count"; order: string }
  | { do: "replace"; order: string; earlier: string }

/** Change the orders of a Todo, which is the later one of each. */
export const writeTodoOrders = (todoId: string, orders: OrderOp[], expectedVersion: number) =>
  patchTodoSchedule(todoId, { orders, expectedVersion })

/** Change the orders of a repeating Todo, and nothing else of it. */
export const writeSeriesOrders = (seriesId: string, orders: OrderOp[]) =>
  patch<{ series: SeriesWire }>(`/api/calendar/series/${encodeURIComponent(seriesId)}`, { orders })

/* ── Words ──────────────────────────────────────────────────────────────────── */

export const KIND_WORDS: Readonly<Record<OrderEdgeKind, string>> = { after: "Comes after", must_after: "Must come after", blocked_by: "Blocked by" }
export const BEFORE_WORDS = "Comes before"
export const HIDDEN_END = "a Todo you can't open"

export const endTitle = (end: OrderEnd | null): string => end?.title ?? HIDDEN_END

/** An end in one line: a Todo by its id and title, a repeat by its title. */
export const endName = (end: OrderEnd | null): string => (end?.type === "todo" ? `${end.id} ${end.title}` : endTitle(end))

/** What tells the two settings apart, where one is picked. */
export function kindHint(kind: OrderKind, later: "todo" | "series"): string {
  if (kind === "after") return "Order only. If the earlier one is skipped or cancelled, this still goes ahead."
  return later === "series"
    ? "Only if the earlier one gets done. If it is skipped, this is skipped too."
    : "Only if the earlier one gets done. If it is cancelled, you're asked what to do."
}

const AFTER_NOTES: Readonly<Record<OrderState, string | null>> = {
  counts: null,
  set_aside: "Set aside",
  gone: "Deleted, so it no longer counts",
  takes_no_time: "Not counted: a repeat that starts an agent takes no time",
  above_or_below: "Not counted: one is above the other",
  done: "Done",
  before_orders: "Cancelled long ago, so nothing waits for it",
  not_planned: "Not counted until this is on the calendar",
  held: "Cancelled: waiting for your choice",
  cancelled: "Cancelled, so this goes ahead",
  loop: "Set aside by the calendar: it would make a loop",
}

/**
 * Who is to choose for a held one, as the reader stands to it. The gateway says `held` of a later one that is closed too,
 * where nobody is: the reply's own `held` says whether anyone still is.
 */
export type HeldChooser = "reader" | "another" | "nobody"

/**
 * What an order says of itself beside the one it comes after; nothing while it simply counts. `closed` is of the later one:
 * one that is done or cancelled goes nowhere, and may have been skipped with the very one this names.
 */
export function stateNote(state: OrderState, chooser: HeldChooser = "reader", closed = false): string | null {
  if (state === "cancelled" && closed) return "Cancelled"
  if (state !== "held" || chooser === "reader") return AFTER_NOTES[state]
  return chooser === "another" ? "Cancelled: waiting for a choice" : "Cancelled"
}

const isClosed = (end: OrderEnd | undefined): boolean => end?.type === "todo" && (end.status === "done" || end.status === "cancelled")

/** The states whose words, told from the earlier end, say what the later one will do. */
const AHEAD: ReadonlySet<OrderState> = new Set(["done", "held", "cancelled", "not_planned"])

/** The same, told from the earlier end, where "cancelled" is of this one. */
export function beforeNote(state: OrderState, later?: OrderEnd): string | null {
  // A later one that is closed does nothing more.
  if (isClosed(later) && AHEAD.has(state)) return null
  if (state === "done") return "This is done, so it goes ahead"
  if (state === "held") return "It is waiting for a choice"
  if (state === "cancelled") return "It goes ahead"
  if (state === "not_planned") return "Not counted until it is on the calendar"
  return AFTER_NOTES[state]
}

/** Whether "Set aside" does anything to an order in this state. */
export const canSetAside = (state: OrderState): boolean => state === "counts" || state === "loop"

/* ── What the calendar says (FR-040 to FR-044) ──────────────────────────────── */

export const OUT_OF_ORDER = "Out of order"
/** Beside the earlier ones that set where a block is, whichever kind of order each one is. */
export const AFTER_FACT = "After"

/** Several in one line, each said once: "A", "A and B", "A, B and C". */
export function listed(names: readonly string[]): string {
  const once = [...new Set(names)]
  return once.length < 2 ? once.join("") : `${once.slice(0, -1).join(", ")} and ${once[once.length - 1]}`
}

export const endNames = (ends: readonly (OrderEnd | null)[]): string => listed(ends.map(endName))

export const waitingFor = (ends: readonly (OrderEnd | null)[]): string => `Waiting for ${ends.length > 0 ? endNames(ends) : "another Todo"}`

/** Of the two that are out of order, the one that should come second is said first, as the order reads. */
export const shouldFollow = (later: string, earlier: OrderEnd | string | null): string =>
  `${later} comes after ${typeof earlier === "string" ? earlier : endName(earlier)}`

/** The way to the one being waited for, and its whole name for who cannot see which row it is on. */
export const openWords = (end: OrderEnd): { said: string; name: string } =>
  (end.type === "todo" ? { said: `Open ${end.id}`, name: `Open ${endName(end)}` } : { said: "Open the repeat", name: `Open the repeat ${end.title}` })

export const skippedBecause = (end: OrderEnd | null): string => `Skipped because ${endName(end)} was skipped`

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** "ACM-1 Write was cancelled", to begin a line with. */
export const cancelledWords = (ends: readonly (OrderEnd | null)[]): string =>
  `${capital(endNames(ends))} ${new Set(ends.map(endName)).size === 1 ? "was" : "were"} cancelled`

/** Whose choice a held one is waiting for, as its reader stands to it. */
export const heldState = (mine: boolean): string => (mine ? "Waiting for your choice" : "Waiting for a choice")

/** Why a Todo or a repeat is held. `mine` is false for one who may read it and not choose. */
export function heldQuestion(ends: readonly (OrderEnd | null)[], later: "todo" | "series", mine: boolean): string {
  const names = [...new Set(ends.map((end) => (end ? `“${end.title}”` : HIDDEN_END)))]
  const cancelled = `${capital(listed(names))} ${names.length === 1 ? "was" : "were"} cancelled`
  if (later === "series") return `${cancelled}, so none of its days get time until ${mine ? "you choose" : "somebody chooses"}.`
  return `${cancelled}, so this is waiting for ${mine ? "your" : "a"} choice.`
}

/** The quick fix that sets orders aside, naming every earlier one. */
export const setAsideWords = (ends: readonly (OrderEnd | null)[], orders: number): string =>
  `Set aside the ${orders === 1 ? "order" : "orders"} after ${endNames(ends)}`
/** Said before it is pressed, where one of them is the repeat's and so goes for more than the day it is pressed on. */
export const EVERY_DAY = "For every day of the repeat"

/* ── Changes not yet sent ───────────────────────────────────────────────────── */

/** A change as an editor holds it until Save: the operation, with the end it names, so that it can be shown. */
export type OrderDraft =
  | { do: "set"; kind: OrderKind; end: OrderEnd }
  | { do: "remove" | "set_aside" | "count"; order: string }
  | { do: "replace"; order: string; end: OrderEnd }

export function draftOps(drafts: readonly OrderDraft[]): OrderOp[] {
  return drafts.map((draft) => {
    if (draft.do === "set") return { do: "set", earlier: draft.end.id, kind: draft.kind }
    if (draft.do === "replace") return { do: "replace", order: draft.order, earlier: draft.end.id }
    return draft
  })
}

/** An order as an editor shows it; one that is not saved yet has `added`. */
export type OrderRow = AfterOrderWire & { added?: true }

const addedRow = (kind: OrderKind, end: OrderEnd): OrderRow => ({ id: `new:${end.id}`, kind, state: "counts", earlier: end, added: true })

/** One row for each earlier one that was set here: setting it again replaces its kind. A link is left beside it. */
function withSet(rows: OrderRow[], kind: OrderKind, end: OrderEnd): OrderRow[] {
  const same = (row: OrderRow) => row.kind !== "blocked_by" && row.earlier?.id === end.id
  const at = rows.findIndex(same)
  if (at < 0) return [...rows, addedRow(kind, end)]
  return rows.map((row, index) => (index === at ? { ...row, kind, state: "counts" } : row))
}

const inState = (rows: OrderRow[], id: string, state: OrderState): OrderRow[] => rows.map((row) => (row.id === id ? { ...row, state } : row))

function applied(rows: OrderRow[], draft: OrderDraft): OrderRow[] {
  switch (draft.do) {
    case "set": return withSet(rows, draft.kind, draft.end)
    case "remove": return rows.filter((row) => row.id !== draft.order)
    case "set_aside": return inState(rows, draft.order, "set_aside")
    case "count": return inState(rows, draft.order, "counts")
    case "replace": {
      const old = rows.find((row) => row.id === draft.order)
      const kind = old?.kind === "after" ? "after" : "must_after"
      return withSet(inState(rows, draft.order, "set_aside"), kind, draft.end)
    }
  }
}

/** The orders as they will be once these changes are saved. */
export const draftedRows = (saved: readonly AfterOrderWire[], drafts: readonly OrderDraft[]): OrderRow[] => drafts.reduce(applied, [...saved])

const names = (draft: OrderDraft, row: OrderRow): boolean =>
  (draft.do === "set" || draft.do === "replace" ? row.earlier?.id === draft.end.id : draft.order === row.id)

/** Take a row away: one that was only added is forgotten, and a saved one is to be removed. */
export function draftRemove(drafts: readonly OrderDraft[], row: OrderRow): OrderDraft[] {
  if (row.added) return drafts.filter((draft) => !((draft.do === "set" || draft.do === "replace") && names(draft, row)))
  // What was changed of it goes with it, and so does a new kind of it that was not yet saved.
  const rest = drafts.filter((draft) => !names(draft, row) || draft.do === "replace")
  return [...rest, { do: "remove", order: row.id }]
}

export const draftSetAside = (drafts: readonly OrderDraft[], row: OrderRow): OrderDraft[] => [
  ...drafts.filter((draft) => !(draft.do === "count" && draft.order === row.id)),
  { do: "set_aside", order: row.id },
]

/** "Count again": one set aside here and not saved is only let go of. */
export function draftCount(drafts: readonly OrderDraft[], row: OrderRow): OrderDraft[] {
  const rest = drafts.filter((draft) => !(draft.do === "set_aside" && draft.order === row.id))
  return rest.length < drafts.length ? rest : [...drafts, { do: "count", order: row.id }]
}

/* ── A held one (FR-033) ────────────────────────────────────────────────────── */

/** "Go ahead anyway": every order it is held by is set aside. */
export const goAhead = (held: readonly AfterOrderWire[]): OrderDraft[] => held.map((entry) => ({ do: "set_aside", order: entry.id }))

/** "Wait for another Todo": the first is replaced, which keeps its kind, and any other it was held by is set aside. */
export function waitFor(held: readonly AfterOrderWire[], end: OrderEnd): OrderDraft[] {
  const [first, ...rest] = held
  return [{ do: "replace", order: first.id, end }, ...goAhead(rest)]
}

/** The orders of its own that hold it: a repeat's are chosen on the repeat. */
export const heldBy = (orders: OrdersWire): AfterOrderWire[] => orders.after.filter((entry) => entry.state === "held" && !entry.from)
