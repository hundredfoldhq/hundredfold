import type { SharedData, SharedEdit, SharedItem, SharedKind } from "./shared-types.js";

/**
 * A live copy of one shared key, changed only by applying edits. The gateway and an app's worker each hold one and apply
 * the same edits to it, so they cannot drift apart. Nothing stored in a copy is ever changed in place: an update puts a
 * new object where the old one was, so whatever was handed out stays as it was.
 */

/** A list item's place. Updating an item replaces what the slot holds, not the slot, so `byId` needs no second look. */
export interface Slot {
  item: SharedItem;
}

export type Copy =
  | { kind: "value"; value: unknown }
  | { kind: "list"; slots: Slot[]; byId: Map<string, Slot> }
  | { kind: "map"; entries: Map<string, unknown> };

type ListCopy = Extract<Copy, { kind: "list" }>;
type MapCopy = Extract<Copy, { kind: "map" }>;

/** `seal` is applied to everything that enters a copy. */
export type Seal = <T>(value: T) => T;

const asIs: Seal = (value) => value;

export function copyOf(data: SharedData, seal: Seal = asIs): Copy {
  if (data.kind === "value") return { kind: "value", value: seal(data.value) };
  if (data.kind === "map") return { kind: "map", entries: new Map(Object.entries((data.value ?? {}) as object).map(([key, value]) => [key, seal(value)])) };
  const slots = ((data.value ?? []) as SharedItem[]).map((item) => ({ item: seal(item) }));
  return { kind: "list", slots, byId: new Map(slots.map((slot) => [slot.item.id, slot])) };
}

export function emptyData(kind: SharedKind): SharedData {
  if (kind === "value") return { kind, value: null };
  return { kind, value: kind === "list" ? [] : {} };
}

export function dataOf(copy: Copy): SharedData {
  if (copy.kind === "value") return { kind: "value", value: copy.value };
  // `fromEntries` defines each key, so a map key called `__proto__` is only a key.
  if (copy.kind === "map") return { kind: "map", value: Object.fromEntries(copy.entries) };
  return { kind: "list", value: copy.slots.map((slot) => slot.item) };
}

function moveSlot(list: ListCopy, id: string, toIndex: number): void {
  const slot = list.byId.get(id);
  if (!slot) return;
  list.slots.splice(list.slots.indexOf(slot), 1);
  list.slots.splice(toIndex, 0, slot);
}

type ListOp = "push" | "update" | "remove" | "move" | "clear";
type ListApplier<Op extends ListOp> = (list: ListCopy, edit: Extract<SharedEdit, { op: Op }>, seal: Seal) => void;

const ON_LIST: { [Op in ListOp]: ListApplier<Op> } = {
  push: (list, edit, seal) => {
    const slot = { item: seal(edit.item) };
    list.slots.splice(edit.index, 0, slot);
    list.byId.set(slot.item.id, slot);
  },
  update: (list, edit, seal) => {
    const slot = list.byId.get(edit.id);
    if (slot) slot.item = seal({ ...slot.item, ...edit.patch, id: edit.id, updatedAt: edit.updatedAt });
  },
  remove: (list, edit) => {
    const slot = list.byId.get(edit.id);
    if (!slot) return;
    list.slots.splice(list.slots.indexOf(slot), 1);
    list.byId.delete(edit.id);
  },
  move: (list, edit) => moveSlot(list, edit.id, edit.toIndex),
  clear: (list) => {
    list.slots = [];
    list.byId.clear();
  },
};

function applyToMap(map: MapCopy, edit: SharedEdit, seal: Seal): void {
  if (edit.op === "mapSet") map.entries.set(edit.mapKey, seal(edit.value));
  else if (edit.op === "mapDelete") map.entries.delete(edit.mapKey);
}

/** Apply one edit. An edit that does not fit the copy's kind changes nothing. */
export function applyEdit(copy: Copy, edit: SharedEdit, seal: Seal = asIs): void {
  if (copy.kind === "value") {
    if (edit.op === "set") copy.value = seal(edit.value);
  } else if (copy.kind === "map") applyToMap(copy, edit, seal);
  else (ON_LIST[edit.op as ListOp] as ListApplier<ListOp> | undefined)?.(copy, edit as never, seal);
}
