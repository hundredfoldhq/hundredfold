import type { OrderKind } from "./rows.js";

/**
 * The operations a body's `orders` lists (contracts/http.md, "Writing"). A list of changes and not the whole list of
 * orders: one sent whole would remove an order its sender was not shown.
 */

export type OrderOp =
  | { do: "set"; earlier: string; kind: OrderKind }
  | { do: "remove" | "set_aside" | "count"; order: string }
  | { do: "replace"; order: string; earlier: string };

export const MAX_ORDER_OPS = 20;
/** Longer than any id or ref. */
const MAX_NAME = 200;

const FIELDS: Readonly<Record<OrderOp["do"], readonly string[]>> = {
  set: ["earlier", "kind"], remove: ["order"], set_aside: ["order"], count: ["order"], replace: ["order", "earlier"],
};

const isName = (value: unknown): boolean => typeof value === "string" && value !== "" && value.length <= MAX_NAME;

/** Why one field of an operation is not what it takes, or undefined. */
function fieldProblem(field: string, value: unknown): string | undefined {
  if (field === "kind") return value === "after" || value === "must_after" ? undefined : "orders: kind must be after or must_after";
  return isName(value) ? undefined : `orders: ${field} must be given`;
}

function opProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "orders: each operation must be an object";
  const op = value as Record<string, unknown>;
  const name = op.do;
  if (typeof name !== "string" || !Object.hasOwn(FIELDS, name)) return `orders: do must be one of ${Object.keys(FIELDS).join(", ")}`;
  const fields = FIELDS[name as OrderOp["do"]];
  const extra = Object.keys(op).find((key) => key !== "do" && !fields.includes(key));
  if (extra !== undefined) return `orders: ${name} takes no ${extra}`;
  return fields.map((field) => fieldProblem(field, op[field])).find((problem) => problem !== undefined);
}

/** A body's `orders`, or why it is not one. */
export function parseOrderOps(value: unknown): OrderOp[] | string {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ORDER_OPS) {
    return `orders must be a list of 1 to ${MAX_ORDER_OPS} operations`;
  }
  return value.map(opProblem).find((problem) => problem !== undefined) ?? (value as OrderOp[]);
}
