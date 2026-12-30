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

const AFTER_KINDS: Readonly<Record<EdgeKind, string>> = { after: "Comes after", must_after: "Must come after", blocked_by: "Blocked by" };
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
  not_planned: "not counted: the later one is not on the calendar",
  held: "cancelled",
  cancelled: "cancelled",
  loop: "set aside by the calendar: it would make a loop",
};

/** A line told from the earlier end has the later one as its subject, so what is true of the earlier one says so. */
const BEFORE_STATE_WORDS: Readonly<Record<OrderState, string | null>> = {
  ...STATE_WORDS,
  gone: "no longer counts: this one was deleted",
  done: "this one is done",
  before_orders: "this one was cancelled long ago, so nothing waits for it",
  held: "this one was cancelled",
  cancelled: "this one was cancelled",
};

const note = (words: typeof STATE_WORDS, state: OrderState): string => (words[state] ? `, ${words[state]}` : "");

/** One that is its repeat's is changed there, not on this Todo. */
const where = (from: "series" | undefined): string => (from ? ", set on its repeat" : "");

const afterLine = ({ id, kind, state, from, earlier }: AfterEntry): string =>
  `${AFTER_KINDS[kind]} ${endWords(earlier)} [${id}]${note(STATE_WORDS, state)}${where(from)}`;

const beforeLine = ({ id, kind, state, from, later }: BeforeEntry): string =>
  `${endWords(later)} ${BEFORE_KINDS[kind]} [${id}]${note(BEFORE_STATE_WORDS, state)}${where(from)}`;

/** A line for each order, both ways round, under the line of what has them; nothing where there is none. */
export function ordersText(orders: OrdersReply | undefined, indent = ""): string {
  if (!orders) return "";
  const lines = [...orders.after.map(afterLine), ...orders.before.map(beforeLine)];
  if (orders.held) lines.push("Held: a person has to choose what happens.");
  return lines.map((line) => `\n${indent}${line}`).join("");
}
