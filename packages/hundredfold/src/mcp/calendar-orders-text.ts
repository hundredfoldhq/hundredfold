import type { AfterEntry, BeforeEntry, EndRef, OrdersReply } from "../calendar/orders/view.js";
import type { OrderState } from "../calendar/orders/states.js";
import type { EdgeKind } from "../calendar/orders/rows.js";

/**
 * The orders of a Todo or a repeat as an agent reads them (contracts/http.md, "Agents"). Each is named by the id that the
 * `orders` operations take.
 */

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** An end by what names it in an operation; one the reader may not open is named by nothing. */
export function endWords(end: EndRef | null | undefined): string {
  if (!end) return "a Todo you can't open";
  return end.type === "series" ? `"${oneLine(end.title)}" (repeat ${end.id})` : `${end.id} ${oneLine(end.title)}`;
}

const AFTER_KINDS: Readonly<Record<EdgeKind, string>> = { after: "comes after", must_after: "must come after", blocked_by: "blocked by" };
const BEFORE_KINDS: Readonly<Record<EdgeKind, string>> = { after: "comes after it", must_after: "must come after it", blocked_by: "is blocked by it" };

/** Why an order does not simply count. Told as a fact of the order, so that it is true of a later one that is closed too. */
const STATE_WORDS: Readonly<Record<OrderState, string | null>> = {
  counts: null,
  set_aside: "set aside",
  gone: "no longer counts: deleted",
  takes_no_time: "not counted: a repeat that starts an agent takes no time",
  above_or_below: "not counted: one is above the other",
  done: "done",
  before_orders: "cancelled long ago, so nothing waits for it",
  not_planned: "not counted: not on the calendar",
  held: "cancelled",
  cancelled: "cancelled",
  loop: "set aside by the calendar: it would make a loop",
};

const note = (state: OrderState): string => (STATE_WORDS[state] ? `, ${STATE_WORDS[state]}` : "");

/** One that is its repeat's is changed there, not on this Todo. */
const where = (from: "series" | undefined): string => (from ? ", set on its repeat" : "");

const afterWords = ({ id, kind, state, from, earlier }: AfterEntry): string =>
  `${AFTER_KINDS[kind]} ${endWords(earlier)} [${id}${note(state)}${where(from)}]`;

const beforeWords = ({ id, kind, state, from, later }: BeforeEntry): string =>
  `${endWords(later)} ${BEFORE_KINDS[kind]} [${id}${note(state)}${where(from)}]`;

/** ` Order: …`, or nothing where there is none. */
export function ordersText(orders: OrdersReply | undefined): string {
  if (!orders) return "";
  const said = [...orders.after.map(afterWords), ...orders.before.map(beforeWords)];
  if (said.length === 0) return "";
  const held = orders.held ? " Held: the earlier one was cancelled, and a person has to choose what happens." : "";
  return ` Order: ${said.join("; ")}.${held}`;
}
