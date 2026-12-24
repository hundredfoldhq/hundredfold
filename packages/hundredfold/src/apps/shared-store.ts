import { logger } from "../shared/logger.js";
import type { Literal } from "./describe.js";
import { applyEdit, dataOf } from "./shared-copy.js";
import { SharedError } from "./shared-error.js";
import { emptyKey, loadApp, storedKinds, type AppData } from "./shared-load.js";
import { checkAppCap, planner, type KeyData, type Plan } from "./shared-plan.js";
import { sharedRows } from "./shared-rows.js";
import type { SharedChange, SharedData, SharedKind, SharedReply, SharedSnapshot } from "./shared-types.js";
import { describeThrown } from "./thrown.js";

/**
 * Every app's shared data (research R5). A write is one transaction on the row it affects, with the app's version and
 * stored size; the data is kept parsed in memory for snapshots, and each change is handed to the app's listeners, in
 * order, before the write returns. Only keys the app declares take writes.
 */

export interface Declaration {
  key: string;
  kind: SharedKind;
  /** What a `shared.value` reads as until it is first written. */
  initial?: Literal;
}

export interface SharedListener {
  /** `json` is the change as text, made once however many sockets send it. */
  change: (change: SharedChange, json: () => string) => void;
  /** The app's data is being let go: deleted, or the app turned off. */
  reset: () => void;
}

const signature = (declarations: Declaration[]) => JSON.stringify(declarations.map(({ key, kind, initial }) => [key, kind, initial]));

export class SharedStore {
  private readonly declared = new Map<string, { signature: string; keys: Map<string, Declaration> }>();
  private readonly apps = new Map<string, AppData>();
  private readonly listeners = new Map<string, Set<SharedListener>>();

  /** Take the keys an app's code declares. Returns why not when one of them is already stored as another kind. */
  declare(appId: string, declarations: Declaration[]): string | null {
    const next = signature(declarations);
    if (this.declared.get(appId)?.signature === next) return null;
    const stored = declarations.length > 0 ? storedKinds(appId) : new Map<string, SharedKind>();
    const clash = declarations.find(({ key, kind }) => stored.has(key) && stored.get(key) !== kind);
    if (clash) {
      return `shared data "${clash.key}" is stored as a ${stored.get(clash.key)}, and this code declares it as a ${clash.kind}. Use another key, or delete the app's data (hundredfold app ${appId} purge --yes).`;
    }
    this.add(appId, declarations.filter(({ key }) => !stored.has(key)));
    this.declared.set(appId, { signature: next, keys: new Map(declarations.map((declaration) => [declaration.key, declaration])) });
    return null;
  }

  private add(appId: string, declarations: Declaration[]): void {
    if (declarations.length === 0) return;
    const rows = sharedRows();
    const now = Date.now();
    rows.transaction(() => {
      for (const { key, kind } of declarations) rows.insertKey.run(appId, key, kind, now);
    });
    const app = this.apps.get(appId);
    for (const { key, kind } of declarations) app?.keys.set(key, emptyKey(kind));
  }

  apply(appId: string, key: string, op: unknown): SharedReply {
    const declaration = this.declared.get(appId)?.keys.get(key);
    if (!declaration) throw new SharedError("not-declared", `"${key}" is not shared data this app declares`);
    const { kind, plan } = planner(op);
    if (kind !== declaration.kind) throw new SharedError("kind", `"${key}" is a ${declaration.kind}, and this operation is for a ${kind}`);
    const app = this.app(appId);
    const data = app.keys.get(key)!;
    const planned = plan({ appId, key, data, now: Date.now() });
    if (!planned) return { version: app.version };
    checkAppCap(app.bytes, planned.delta);
    this.commit(appId, app, data, planned);
    this.tell(appId, { key, ...planned.edit, version: app.version });
    return { version: app.version, ...(planned.item ? { item: planned.item } : {}) };
  }

  /** The rows first: a write the database refuses changes nothing in memory. */
  private commit(appId: string, app: AppData, data: KeyData, plan: Plan): void {
    const rows = sharedRows();
    const version = app.version + 1;
    const bytes = app.bytes + plan.delta;
    rows.transaction(() => {
      plan.write(rows);
      rows.setVersion.run(appId, version, bytes);
    });
    applyEdit(data.copy, plan.edit);
    plan.settle();
    Object.assign(app, { version, bytes });
  }

  private tell(appId: string, change: SharedChange): void {
    let text: string | undefined;
    const json = () => (text ??= JSON.stringify(change));
    for (const listener of this.listeners.get(appId) ?? []) {
      try {
        listener.change(change, json);
      } catch (error) {
        // The write has happened; a listener that cannot take it does not undo it.
        logger.warn(`App "${appId}": a shared data change could not be passed on: ${describeThrown(error)}`);
      }
    }
  }

  private app(appId: string): AppData {
    let app = this.apps.get(appId);
    if (!app) {
      app = loadApp(appId);
      this.apps.set(appId, app);
    }
    return app;
  }

  private dataFor(appId: string, key: string, data: KeyData): SharedSnapshot["data"][string] {
    const read = dataOf(data.copy);
    if (read.kind !== "value" || data.sizes.has("")) return read;
    return { kind: "value", value: this.declared.get(appId)?.keys.get(key)?.initial ?? null, unset: true };
  }

  /** One key: a declared one, or one still stored from code that declared it once. */
  read(appId: string, key: string): (SharedData & { key: string; version: number }) | null {
    const app = this.app(appId);
    const data = app.keys.get(key);
    if (!data) return null;
    const { kind, value } = this.dataFor(appId, key, data);
    return { key, kind, value, version: app.version };
  }

  /** Every key, or with `declaredOnly` those the app's code can reach. */
  snapshot(appId: string, { declaredOnly = false } = {}): SharedSnapshot {
    const app = this.app(appId);
    const declared = this.declared.get(appId)?.keys;
    const keys = [...app.keys].filter(([key]) => !declaredOnly || declared?.has(key));
    return { version: app.version, data: Object.fromEntries(keys.map(([key, data]) => [key, this.dataFor(appId, key, data)])) };
  }

  subscribe(appId: string, listener: SharedListener): () => void {
    let listeners = this.listeners.get(appId);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(appId, listeners);
    }
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }

  /** Forget what is held of an app, and tell whoever was listening. Its rows are the caller's business. */
  drop(appId: string): void {
    const listeners = [...(this.listeners.get(appId) ?? [])];
    this.listeners.delete(appId);
    this.apps.delete(appId);
    this.declared.delete(appId);
    for (const listener of listeners) listener.reset();
  }
}
