import { bytesOf } from "./limits.js";
import { copyOf, emptyData, type Copy } from "./shared-copy.js";
import type { KeyData } from "./shared-plan.js";
import { sharedRows, type ItemRow, type KeyRow, type VersionRow } from "./shared-rows.js";
import type { SharedItem, SharedKind } from "./shared-types.js";

/** One app's shared data, read from its rows. */

export interface AppData extends VersionRow {
  keys: Map<string, KeyData>;
}

export function emptyKey(kind: SharedKind): KeyData {
  return { copy: copyOf(emptyData(kind)), sizes: new Map(), pos: new Map() };
}

function loadValue(row: KeyRow): KeyData {
  const data = emptyKey(row.kind);
  if (row.kind !== "value" || row.value === null) return data;
  (data.copy as Extract<Copy, { kind: "value" }>).value = JSON.parse(row.value);
  data.sizes.set("", bytesOf(row.value));
  return data;
}

function loadItem(data: KeyData, row: ItemRow): void {
  const { copy, sizes, pos } = data;
  if (copy.kind === "value") return;
  const value: unknown = JSON.parse(row.value);
  sizes.set(row.itemId, bytesOf(row.itemId) + bytesOf(row.value));
  if (copy.kind === "map") return void copy.entries.set(row.itemId, value);
  const slot = { item: { ...(value as object), id: row.itemId, updatedAt: row.updatedAt } as SharedItem };
  copy.slots.push(slot);
  copy.byId.set(row.itemId, slot);
  pos.set(row.itemId, row.pos!);
}

export function loadApp(appId: string): AppData {
  const rows = sharedRows();
  const keys = new Map((rows.keys.all(appId) as KeyRow[]).map((row) => [row.key, loadValue(row)]));
  for (const row of rows.items.iterate(appId) as IterableIterator<ItemRow>) {
    const data = keys.get(row.key);
    if (data) loadItem(data, row);
  }
  const stored = rows.version.get(appId) as VersionRow | undefined;
  return { version: stored?.version ?? 0, bytes: stored?.bytes ?? 0, keys };
}

export function storedKinds(appId: string): Map<string, SharedKind> {
  return new Map((sharedRows().keys.all(appId) as KeyRow[]).map((row) => [row.key, row.kind]));
}
