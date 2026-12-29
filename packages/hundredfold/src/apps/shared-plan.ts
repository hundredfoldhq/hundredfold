import { randomBytes } from "node:crypto";
import { APP_CAP, bytesOf, encodeJson, MAX_APP_SHARED_BYTES, overValueCap, sizeInKb, VALUE_CAP } from "./limits.js";
import type { Copy, Slot } from "./shared-copy.js";
import { SharedError } from "./shared-error.js";
import type { SharedRows } from "./shared-rows.js";
import type { SharedEdit, SharedItem, SharedKind, SharedOp } from "./shared-types.js";

/**
 * What one write would do (research R5), worked out before anything changes: the edit every copy applies, the rows it
 * touches and how the stored size moves. A refusal throws here, so a refused write leaves nothing behind.
 */

/** One key as the gateway holds it. `sizes` and `pos` are by item id or map key; a value's size is under "". */
export interface KeyData {
  copy: Copy;
  sizes: Map<string, number>;
  pos: Map<string, number>;
}

export interface Target {
  appId: string;
  key: string;
  data: KeyData;
  now: number;
}

export interface Plan {
  edit: SharedEdit;
  /** The change in stored bytes. */
  delta: number;
  write: (rows: SharedRows) => void;
  /** Bring `sizes` and `pos` up to date, once the rows are written. */
  settle: () => void;
  item?: SharedItem;
}

/** Sparse positions, so a move changes one row until a gap runs out. */
export const POS_STEP = 1024;

const ID_LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

const invalid = (message: string) => new SharedError("invalid", message);

/** The value as stored, and as every copy will hold it: what a round trip through JSON leaves. */
function encoded(value: unknown, what: string): { json: string; clean: unknown } {
  let json: string | undefined;
  try {
    json = encodeJson(value);
  } catch (error) {
    throw invalid(`${what} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (json === undefined) throw invalid(`${what} must be a JSON value, not ${typeof value}`);
  return { json, clean: JSON.parse(json) };
}

function capped(bytes: number): number {
  if (overValueCap(bytes)) throw new SharedError("too-large", `one value, list item or map entry is capped at ${VALUE_CAP}; this one is ${sizeInKb(bytes)}`);
  return bytes;
}

/** A write that would grow the app past its cap is refused; one that shrinks it never is. */
export function checkAppCap(bytes: number, delta: number): void {
  if (delta > 0 && bytes + delta > MAX_APP_SHARED_BYTES) throw new SharedError("too-large", `shared data is capped at ${APP_CAP} per app; this write would make it ${sizeInKb(bytes + delta)}`);
}

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** An item's own fields: `id` and `updatedAt` are the gateway's. */
function fieldsOf(value: unknown): Record<string, unknown> {
  const { id: _id, updatedAt: _updatedAt, ...fields } = value as Record<string, unknown>;
  return fields;
}

function listOf({ data }: Target): Extract<Copy, { kind: "list" }> {
  return data.copy as Extract<Copy, { kind: "list" }>;
}

function mapOf({ data }: Target): Extract<Copy, { kind: "map" }> {
  return data.copy as Extract<Copy, { kind: "map" }>;
}

function newId(taken: ReadonlyMap<string, unknown>): string {
  for (;;) {
    const id = Array.from(randomBytes(8), (byte) => ID_LETTERS[byte % ID_LETTERS.length]).join("");
    if (!taken.has(id)) return id;
  }
}

function slotOf(target: Target, id: unknown): Slot {
  if (typeof id !== "string") throw invalid("`id` must be a string");
  const slot = listOf(target).byId.get(id);
  if (!slot) throw new SharedError("no-item", `"${target.key}" has no item "${id}"`);
  return slot;
}

/** What storing `json` under `entry` adds, and the bookkeeping for it. */
function sized(target: Target, entry: string, bytes: number): { delta: number; settle: () => void } {
  const { sizes } = target.data;
  return { delta: bytes - (sizes.get(entry) ?? 0), settle: () => void sizes.set(entry, bytes) };
}

function dropped(target: Target, entry: string): { delta: number; settle: () => void } {
  const { sizes, pos } = target.data;
  return {
    delta: -(sizes.get(entry) ?? 0),
    settle: () => {
      sizes.delete(entry);
      pos.delete(entry);
    },
  };
}

type Planner<Op extends SharedOp["op"]> = (op: Extract<SharedOp, { op: Op }>, target: Target) => Plan | null;

const set: Planner<"set"> = (op, target) => {
  const { appId, key, now } = target;
  const { json, clean } = encoded(op.value, `the value of "${key}"`);
  return { edit: { op: "set", value: clean }, ...sized(target, "", capped(bytesOf(json))), write: (rows) => void rows.setValue.run(json, now, appId, key) };
};

const push: Planner<"push"> = (op, target) => {
  const { appId, key, now, data } = target;
  if (!isFields(op.item)) throw invalid(`an item of "${key}" must be an object`);
  const { json, clean } = encoded(fieldsOf(op.item), `an item of "${key}"`);
  const list = listOf(target);
  const id = newId(list.byId);
  const last = list.slots[list.slots.length - 1];
  const pos = last ? data.pos.get(last.item.id)! + POS_STEP : POS_STEP;
  const item: SharedItem = { ...(clean as Record<string, unknown>), id, updatedAt: now };
  const size = sized(target, id, capped(bytesOf(id) + bytesOf(json)));
  return {
    edit: { op: "push", item, index: list.slots.length },
    delta: size.delta,
    item,
    write: (rows) => void rows.putItem.run(appId, key, id, pos, json, now),
    settle: () => {
      size.settle();
      data.pos.set(id, pos);
    },
  };
};

const update: Planner<"update"> = (op, target) => {
  const { appId, key, now, data } = target;
  if (!isFields(op.patch)) throw invalid("`patch` must be an object");
  const slot = slotOf(target, op.id);
  const patch = fieldsOf(encoded(op.patch, `the patch for "${key}"`).clean);
  const fields = { ...fieldsOf(slot.item), ...patch };
  const { id } = slot.item;
  const json = JSON.stringify(fields);
  return {
    edit: { op: "update", id, patch, updatedAt: now },
    ...sized(target, id, capped(bytesOf(id) + bytesOf(json))),
    item: { ...fields, id, updatedAt: now },
    write: (rows) => void rows.putItem.run(appId, key, id, data.pos.get(id)!, json, now),
  };
};

const remove: Planner<"remove"> = (op, target) => {
  const { appId, key } = target;
  if (typeof op.id !== "string") throw invalid("`id` must be a string");
  if (!listOf(target).byId.has(op.id)) return null;
  return { edit: { op: "remove", id: op.id }, ...dropped(target, op.id), write: (rows) => void rows.deleteItem.run(appId, key, op.id) };
};

/** A position strictly between two neighbours, or null when none is left. */
function between(before: number | undefined, after: number | undefined): number | null {
  if (before === undefined) return after === undefined ? POS_STEP : after - POS_STEP;
  if (after === undefined) return before + POS_STEP;
  const middle = Math.floor((before + after) / 2);
  return middle > before && middle < after ? middle : null;
}

/** The new positions of a move: the one moved item, or every item when its neighbours have no gap left. */
function positions(target: Target, moved: Slot, toIndex: number): Array<[string, number]> {
  const others = listOf(target).slots.filter((slot) => slot !== moved);
  const posOf = (slot: Slot | undefined) => (slot ? target.data.pos.get(slot.item.id) : undefined);
  const pos = between(posOf(others[toIndex - 1]), posOf(others[toIndex]));
  if (pos !== null) return [[moved.item.id, pos]];
  others.splice(toIndex, 0, moved);
  return others.map((slot, index) => [slot.item.id, (index + 1) * POS_STEP]);
}

const move: Planner<"move"> = (op, target) => {
  const { appId, key, data } = target;
  if (!Number.isInteger(op.toIndex)) throw invalid("`toIndex` must be a whole number");
  const slot = slotOf(target, op.id);
  const { slots } = listOf(target);
  const toIndex = Math.max(0, Math.min(op.toIndex, slots.length - 1));
  if (slots[toIndex] === slot) return null;
  const moved = positions(target, slot, toIndex);
  return {
    edit: { op: "move", id: slot.item.id, toIndex },
    delta: 0,
    write: (rows) => {
      for (const [id, pos] of moved) rows.setPos.run(pos, appId, key, id);
    },
    settle: () => {
      for (const [id, pos] of moved) data.pos.set(id, pos);
    },
  };
};

const clear: Planner<"clear"> = (_op, target) => {
  const { appId, key, data } = target;
  if (listOf(target).slots.length === 0) return null;
  let stored = 0;
  for (const bytes of data.sizes.values()) stored += bytes;
  return {
    edit: { op: "clear" },
    delta: -stored,
    write: (rows) => void rows.clearItems.run(appId, key),
    settle: () => {
      data.sizes.clear();
      data.pos.clear();
    },
  };
};

function mapKeyOf(value: unknown): string {
  if (typeof value !== "string") throw invalid("`mapKey` must be a string");
  return value;
}

const mapSet: Planner<"mapSet"> = (op, target) => {
  const { appId, key, now } = target;
  const mapKey = mapKeyOf(op.mapKey);
  const { json, clean } = encoded(op.value, `an entry of "${key}"`);
  return {
    edit: { op: "mapSet", mapKey, value: clean },
    ...sized(target, mapKey, capped(bytesOf(mapKey) + bytesOf(json))),
    write: (rows) => void rows.putItem.run(appId, key, mapKey, null, json, now),
  };
};

const mapDelete: Planner<"mapDelete"> = (op, target) => {
  const { appId, key } = target;
  const mapKey = mapKeyOf(op.mapKey);
  if (!mapOf(target).entries.has(mapKey)) return null;
  return { edit: { op: "mapDelete", mapKey }, ...dropped(target, mapKey), write: (rows) => void rows.deleteItem.run(appId, key, mapKey) };
};

const PLANNERS: { [Op in SharedOp["op"]]: { kind: SharedKind; plan: Planner<Op> } } = {
  set: { kind: "value", plan: set },
  push: { kind: "list", plan: push },
  update: { kind: "list", plan: update },
  remove: { kind: "list", plan: remove },
  move: { kind: "list", plan: move },
  clear: { kind: "list", plan: clear },
  mapSet: { kind: "map", plan: mapSet },
  mapDelete: { kind: "map", plan: mapDelete },
};

/** The kind an op works on, and how to plan it. The op arrived from a page or a worker, so nothing about it is assumed. */
export function planner(op: unknown): { kind: SharedKind; plan: (target: Target) => Plan | null } {
  const name = isFields(op) && typeof op.op === "string" ? op.op : "";
  if (!Object.hasOwn(PLANNERS, name)) throw invalid(`unknown shared data operation "${name}"`);
  const { kind, plan } = PLANNERS[name as SharedOp["op"]];
  return { kind, plan: (target) => (plan as Planner<SharedOp["op"]>)(op as SharedOp, target) };
}
