/** Shared data's messages (contract §9), the same between the gateway, its sockets and an app's worker. */

export type SharedKind = "value" | "list" | "map";

export type SharedItem = Record<string, unknown> & { id: string; updatedAt: number };

export type SharedOp =
  | { op: "set"; value: unknown }
  | { op: "push"; item: unknown }
  | { op: "update"; id: string; patch: object }
  | { op: "remove"; id: string }
  | { op: "move"; id: string; toIndex: number }
  | { op: "clear" }
  | { op: "mapSet"; mapKey: string; value: unknown }
  | { op: "mapDelete"; mapKey: string };

/** One applied write. `version` is the app's, one higher per change. */
export type SharedChange = { key: string; version: number } & SharedEdit;

export type SharedEdit =
  | { op: "set"; value: unknown }
  | { op: "push"; item: SharedItem; index: number }
  | { op: "update"; id: string; patch: object; updatedAt: number }
  | { op: "remove"; id: string }
  | { op: "move"; id: string; toIndex: number }
  | { op: "clear" }
  | { op: "mapSet"; mapKey: string; value: unknown }
  | { op: "mapDelete"; mapKey: string };

/** A key's whole value: the value itself, a list's items in order, or a map as an object. */
export interface SharedData {
  kind: SharedKind;
  value: unknown;
}

export interface SharedSnapshot {
  version: number;
  /** `unset`: a value never written, which reads as the initial value of the code that asks. */
  data: Record<string, SharedData & { unset?: true }>;
}

/** What a write answers: the version it left the app at, and the item for `push` and `update`. */
export interface SharedReply {
  version: number;
  item?: SharedItem;
}
