import type { Database as DatabaseType } from "better-sqlite3";
import type { HookActor } from "../../board-hooks/types.js";
import { notifyOperatorChannel } from "../../sessions/operator-notification.js";
import { calendarOn } from "../../shared/calendar-config.js";
import { logger } from "../../shared/logger.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { isPlaced } from "../apply.js";
import { googleOf } from "../hooks/actor.js";
import { ownerIsActive } from "../owner-active.js";
import type { CalendarRepair } from "../repair-service.js";
import { ownerTimeZone, type CalendarConfigSource } from "../store.js";
import {
  claimToldError, listConnectedOwners, markSynced, readConnection, readSyncTokens, releaseToldError, saveSyncToken,
  setConnectionError, setDedicatedCalendar, type GoogleConnection,
} from "./connections.js";
import type { SyncContext } from "./context.js";
import { GoogleError } from "./http.js";
import { createRuleTodos, reconcileLinks } from "./links.js";
import type { GoogleAuth } from "./oauth.js";
import { pullCalendars } from "./pull.js";
import { pushOwnEvents } from "./push.js";
import { reconcileOwnEvents } from "./reconcile.js";
import { LOOK_BACK_MS } from "./wanted.js";

/**
 * Two-way sync of each connected calendar (plan §4): every two minutes, on request and before a scheduler run. One
 * sync of an owner at a time; a request made during one runs once more after it. While Google is down, scheduling
 * goes on with what was last read and Hundredfold's own events wait to be written.
 */

export const SYNC_INTERVAL_MS = 2 * 60_000;
/** How often a due calendar is looked for. */
const TICK_MS = 60_000;
const MAX_BACKOFF_MS = 4 * 60 * 60_000;
/** A passing fault is not worth a message; this many in a row, each waited out for longer, is half an hour of them. */
const TELL_AFTER = 5;
/** What the dedicated calendar is called in Google. */
export const CALENDAR_NAME = "Hundredfold";

const LOST_CALENDAR =
  "The Hundredfold calendar was deleted in Google. Disconnect Google and connect it again to make a new one.";

export interface GoogleSyncDeps {
  db(): DatabaseType;
  config(): CalendarConfigSource;
  auth(): GoogleAuth;
  repair(): CalendarRepair;
  /** The owner's personal board, made on first need. */
  personalBoard(owner: string): string;
  now?(): number;
  /** Tell a calendar's owner something; false when it reached nobody. */
  tell?(owner: string, message: string): Promise<boolean>;
}

/** Only the operator has a channel; everyone else reads it in the app (call C12). */
function tellByChannel(owner: string, message: string): Promise<boolean> {
  if (owner !== OPERATOR_ASSIGNEE) return Promise.resolve(true);
  return new Promise((resolve) => notifyOperatorChannel(`Calendar: ${message}`, resolve));
}

/** The account was disconnected or swapped mid-sync: what is left of the sync is about nothing. */
class Disconnected extends Error {}

type Listener = (owner: string) => void;
/** `cause` is who made the change: the person whose Google it is, or whoever changed here what is read from it. */
type ChangeListener = (owner: string, cause: HookActor) => void;

export class GoogleSync {
  private readonly queue = new Map<string, Promise<void>>();
  /** Owners with a sync waiting its turn: another request joins it. */
  private readonly waiting = new Map<string, Promise<void>>();
  private readonly due = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  private readonly listeners = new Set<ChangeListener>();
  private readonly syncedListeners = new Set<Listener>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: GoogleSyncDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Hear when a sync brought changes from Google in: what a scheduler run and open views follow (FR-054). */
  onExternalChanges(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Hear whenever a sync went through or failed, whatever it brought: what a view of its status follows (FR-009). */
  onSynced(listener: Listener): () => void {
    this.syncedListeners.add(listener);
    return () => void this.syncedListeners.delete(listener);
  }

  announce(owner: string, cause: HookActor = googleOf(owner)): void {
    this.deps.repair().request(owner, cause);
    for (const listener of this.listeners) listener(owner, cause);
  }

  /** Run `task` when nothing else is working on this owner's connection. */
  exclusive<T>(owner: string, task: () => Promise<T>): Promise<T> {
    const result = (this.queue.get(owner) ?? Promise.resolve()).then(task);
    const tail = result.then(() => undefined, () => undefined);
    this.queue.set(owner, tail);
    void tail.then(() => {
      if (this.queue.get(owner) === tail) this.queue.delete(owner);
    });
    return result;
  }

  /** Sync this calendar now. Never rejects: what went wrong is on the connection (FR-009). */
  sync(owner: string): Promise<void> {
    let next = this.waiting.get(owner);
    if (!next) {
      next = this.exclusive(owner, () => {
        this.waiting.delete(owner);
        return this.attempt(owner);
      });
      this.waiting.set(owner, next);
    }
    return next;
  }

  private async attempt(owner: string): Promise<void> {
    try {
      if (!(await this.cycle(owner))) return;
      markSynced(this.deps.db(), owner, new Date(this.now()).toISOString());
      this.failures.delete(owner);
      this.due.set(owner, this.now() + SYNC_INTERVAL_MS);
    } catch (err) {
      if (err instanceof Disconnected) return;
      this.failed(owner, err);
    }
    for (const listener of this.syncedListeners) listener(owner);
  }

  private failed(owner: string, err: unknown): void {
    const count = (this.failures.get(owner) ?? 0) + 1;
    this.failures.set(owner, count);
    this.due.set(owner, this.now() + Math.min(SYNC_INTERVAL_MS * 2 ** (count - 1), MAX_BACKOFF_MS));
    // An expired grant is said, and told, where the tokens are renewed.
    if (err instanceof GoogleError && (err.kind === "auth_expired" || err.kind === "not_connected")) return;
    const message = err instanceof GoogleError ? err.message : "The calendar could not be synced";
    // A GoogleError carries no credential; anything else is our own fault and its message is for the log.
    logger.warn(`[calendar] sync failed for ${owner}: ${err instanceof Error ? err.message : String(err)}`);
    const db = this.deps.db();
    if (readConnection(db, owner)?.status === "auth_expired") return;
    setConnectionError(db, owner, "error", message);
    if (count >= TELL_AFTER) this.tellOnce(owner, `Google sync is failing: ${message}`);
  }

  private tellOnce(owner: string, message: string): void {
    const db = this.deps.db();
    const at = new Date(this.now()).toISOString();
    if (!claimToldError(db, owner, at)) return;
    void (this.deps.tell ?? tellByChannel)(owner, message).catch(() => false).then((told) => {
      if (!told) releaseToldError(db, owner, at);
    });
  }

  /** What a write for this owner's connection works with. */
  contextFor(owner: string): SyncContext {
    const db = this.deps.db();
    const connection = readConnection(db, owner);
    if (!connection) throw new GoogleError("not_connected", "Google is not connected");
    const { account, hideTitles } = connection;
    return {
      db, owner, hideTitles, now: this.now(), config: this.deps.config(), client: this.deps.auth().calendar(owner),
      ifStillConnected: (write) => db.transaction(() => {
        if (readConnection(db, owner)?.account !== account || !ownerIsActive(db, owner)) throw new Disconnected();
        write(db);
      }).immediate(),
      personalBoard: () => this.deps.personalBoard(owner),
      tell: (message) => void (this.deps.tell ?? tellByChannel)(owner, message).catch(() => false),
    };
  }

  /** The calendar Hundredfold writes to, made on the first sync. */
  private async dedicated(context: SyncContext, connection: GoogleConnection): Promise<string> {
    if (connection.dedicatedCalendarId) return connection.dedicatedCalendarId;
    const zone = ownerTimeZone(context.db, context.owner, context.config);
    const { id } = await context.client.createCalendar(CALENDAR_NAME, zone);
    context.ifStillConnected((db) => setDedicatedCalendar(db, context.owner, id));
    return id;
  }

  private async readOwn(context: SyncContext, calendarId: string) {
    const syncToken = readSyncTokens(context.db, context.owner)[calendarId];
    const timeMin = new Date(context.now - LOOK_BACK_MS).toISOString();
    try {
      return await context.client.listEvents(calendarId, { syncToken, timeMin });
    } catch (err) {
      if (err instanceof GoogleError && err.kind === "not_found") {
        throw new GoogleError("not_found", LOST_CALENDAR, err.status);
      }
      throw err;
    }
  }

  /** False when there was nothing to do. Google's side is read and applied first, then ours is written. */
  private async cycle(owner: string): Promise<boolean> {
    const db = this.deps.db();
    const connection = readConnection(db, owner);
    if (!connection || connection.status === "auth_expired" || !isPlaced(db, owner, this.deps.config())) return false;
    // A disabled account is not synced: its tokens and events wait, and the next sync after it is enabled goes on from them.
    if (!ownerIsActive(db, owner)) return false;
    this.deps.repair().flush(owner);
    const context = this.contextFor(owner);
    const calendarId = await this.dedicated(context, connection);
    const calendars = await context.client.listCalendars();
    const pulled = await pullCalendars(context, connection, calendars);
    const own = await this.readOwn(context, calendarId);
    const strays = reconcileOwnEvents(context, calendarId, own.events);
    context.ifStillConnected((open) => saveSyncToken(open, owner, calendarId, own.nextSyncToken));
    await reconcileLinks(context, pulled.gone);
    await createRuleTodos(context, connection.todoRules);
    // Placed again before writing, so what goes to Google already answers what came from it.
    this.deps.repair().run(owner);
    await pushOwnEvents(context, calendarId, strays);
    if (pulled.changed) this.announce(owner);
    return true;
  }

  private tick(): void {
    if (!calendarOn(this.deps.config())) return;
    for (const owner of listConnectedOwners(this.deps.db())) {
      if (!ownerIsActive(this.deps.db(), owner)) continue;
      // A sync ends a moment after the tick that began it, so to the second it would be due just after a tick and wait for the next.
      if ((this.due.get(owner) ?? 0) <= this.now() + TICK_MS / 2) void this.sync(owner);
    }
  }

  private tickQuietly(): void {
    try {
      this.tick();
    } catch (error) {
      logger.warn(`[calendar] the sync sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  start(): void {
    this.timer = setInterval(() => this.tickQuietly(), TICK_MS);
    this.timer.unref?.();
    setImmediate(() => this.tickQuietly());
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
