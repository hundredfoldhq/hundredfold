import { bytesOf, encodeJson, overValueCap, sizeInKb, VALUE_CAP } from "../limits.js";
import { applyEdit, copyOf, type Copy } from "../shared-copy.js";
import type { SharedChange, SharedItem, SharedKind, SharedOp, SharedReply, SharedSnapshot } from "../shared-types.js";

/**
 * The worker's live copy of the app's shared data (contract §4). Reads answer from it at once; a write is a request to
 * the gateway, whose change reaches the copy before the write's answer does. What a read hands out is frozen: changing it
 * would change this copy alone, which nobody else would ever see.
 */

type Send = (key: string, op: SharedOp) => Promise<SharedReply>;

let copies = new Map<string, Copy>();
let send: Send = () => Promise.reject(new Error("shared data is not available here"));

function freeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
}

export function startShared(snapshot: SharedSnapshot, write: Send): void {
  copies = new Map(Object.entries(snapshot.data).map(([key, data]) => [key, copyOf(data, freeze)]));
  send = write;
}

export function applyShared(change: SharedChange): void {
  const copy = copies.get(change.key);
  if (copy) applyEdit(copy, change, freeze);
}

function copyFor<Kind extends SharedKind>(key: string, kind: Kind): Extract<Copy, { kind: Kind }> {
  const copy = copies.get(key);
  if (copy?.kind !== kind) throw new Error(`"${key}" is not shared data this app declares as a ${kind}`);
  return copy as Extract<Copy, { kind: Kind }>;
}

/** What an op carries that the cap counts. */
function payloadOf(op: SharedOp): unknown[] {
  if (op.op === "set") return [op.value];
  if (op.op === "push") return [op.item];
  if (op.op === "update") return [op.patch];
  return op.op === "mapSet" ? [op.mapKey, op.value] : [];
}

/** Refused before it is posted: copying a huge value to the gateway's thread would stall every request there. What is
 *  posted is the JSON that was measured, never the object itself, which may hold far more than its JSON does (a `Map`,
 *  a class with `toJSON`) and may not be copyable at all. */
async function write(key: string, op: SharedOp): Promise<SharedReply> {
  const sent = JSON.parse(JSON.stringify(op)) as SharedOp;
  let bytes = 0;
  for (const part of payloadOf(sent)) bytes += bytesOf(encodeJson(part) ?? "");
  if (overValueCap(bytes)) throw new RangeError(`one value, list item or map entry is capped at ${VALUE_CAP}; this one is ${sizeInKb(bytes)}`);
  return send(key, sent);
}

const done = () => {};
const itemOf = (reply: SharedReply) => freeze(reply.item!);

function value(key: string) {
  return {
    get: () => copyFor(key, "value").value,
    set: (next: unknown) => write(key, { op: "set", value: next }).then(() => next),
  };
}

function list(key: string) {
  return {
    all: (): SharedItem[] => copyFor(key, "list").slots.map((slot) => slot.item),
    get: (id: string) => copyFor(key, "list").byId.get(id)?.item,
    push: (item: unknown) => write(key, { op: "push", item }).then(itemOf),
    update: (id: string, patch: object) => write(key, { op: "update", id, patch }).then(itemOf),
    remove: (id: string) => write(key, { op: "remove", id }).then(done),
    move: (id: string, toIndex: number) => write(key, { op: "move", id, toIndex }).then(done),
    clear: () => write(key, { op: "clear" }).then(done),
  };
}

function map(key: string) {
  return {
    get: (mapKey: string) => copyFor(key, "map").entries.get(mapKey),
    set: (mapKey: string, next: unknown) => write(key, { op: "mapSet", mapKey, value: next }).then(done),
    delete: (mapKey: string) => write(key, { op: "mapDelete", mapKey }).then(done),
    entries: () => [...copyFor(key, "map").entries],
  };
}

export const shared = { value, list, map };
