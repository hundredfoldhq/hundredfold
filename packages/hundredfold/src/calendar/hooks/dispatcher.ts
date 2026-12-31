import type { ApiContext } from "../../gateway/api.js";
import { suppressionReason } from "../../board-hooks/loop-guard.js";
import type { ActionOutcome } from "../../board-hooks/types.js";
import { calendarOn } from "../../shared/calendar-config.js";
import { hookEvents, runnableHooks, type BoardHookConfig, type BoardHookMatch } from "../../shared/board-hooks-config.js";
import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import { redactText } from "../../shared/redact.js";
import { standingOf } from "../causes.js";
import { onCalendarChanges, onDeadlineChanges } from "../changes.js";
import type { GoogleSync } from "../google/sync.js";
import { CALENDAR_ACTION_ORDER, runCalendarAction, type CalendarActionKind } from "./actions.js";
import { atRiskEvent, eventsOfSet, syncedEvent, type RawEvent } from "./events.js";
import { digestOf, noteBehindFiring, tellHook, type CalendarHookPayload } from "./payload.js";
import type { NoteBehind } from "../privacy/session-people.js";
import { finishRun, insertRun, interruptLeftoverRuns, newRunId } from "./run-store.js";

/**
 * Board hooks on calendar events (FR-054, research R8). Each event is heard once where a change set commits (or where
 * the repair service finds the at-risk list changed, or a sync brings Google's changes in), handled on the next turn of
 * the loop so no write waits on a hook, and fired only while `calendar.enabled` is on. Everything about a hook that a
 * Todo's event does holds here: nothing a board member does fires one, a session a hook started cannot fire that hook
 * again through what it writes, and a failure is recorded on the run and never reaches the write.
 */

/** A calendar event has no Todo: of a hook's match fields only `actor` can fit it, and any other one means "not this event". */
function matches(match: BoardHookMatch | undefined, raw: { actor: { kind: string; employee?: string } }): boolean {
  if (!match) return true;
  const { actor, ...todoFields } = match;
  if (Object.keys(todoFields).length > 0) return false;
  if (actor === undefined) return true;
  const wanted = Array.isArray(actor) ? actor : [actor];
  return wanted.includes(raw.actor.kind) || (raw.actor.employee !== undefined && wanted.includes(raw.actor.employee));
}

function emitRun(context: ApiContext, id: string, hook: string, status: string): void {
  try {
    context.emit("hooks:run", { id, hook, status });
  } catch (error) {
    logger.warn(`hooks:run emit failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const errorOutcome = (error: unknown): ActionOutcome =>
  ({ status: "error", error: redactText(error instanceof Error ? error.message : String(error)) });

interface Action { hook: BoardHookConfig; kind: CalendarActionKind; id: string }

/** What a firing hands every action of its hook: the payload, the private Todos it names, and who is behind it for notes. */
interface Firing { payload: CalendarHookPayload; named: string[]; noteBehind: NoteBehind }

function launch(context: ApiContext, { hook, kind, id }: Action, { payload, named, noteBehind }: Firing): void {
  insertRun({ id, hookId: hook.name, event: payload.event, owner: payload.owner, payloadDigest: digestOf(payload), action: kind, status: "running", chain: payload.chain });
  emitRun(context, id, hook.name, "running");
  let pending: Promise<ActionOutcome>;
  try {
    pending = runCalendarAction(context, hook, kind, payload, named, noteBehind);
  } catch (error) {
    pending = Promise.resolve(errorOutcome(error));
  }
  void pending.catch(errorOutcome).then((outcome) => {
    try {
      const status = finishRun(id, outcome);
      if (status) emitRun(context, id, hook.name, status);
    } catch (error) {
      logger.warn(`calendar hook ${hook.name}: could not record the outcome of ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

function fire(context: ApiContext, hook: BoardHookConfig, raw: RawEvent): void {
  const db = initDb();
  const told = tellHook(db, hook, raw);
  if (!told) return;
  const { base, named } = told;
  // Members start, wake and steer no agent: nothing a member does fires a hook, nor what the placer or a run does for them.
  const { memberOnly, chain } = standingOf(raw.causes.length > 0 ? raw.causes : [base.actor]);
  if (memberOnly || !matches(hook.match, base)) return;
  const reason = suppressionReason(hook, chain);
  const fireId = newRunId();
  const payload: CalendarHookPayload = { ...base, fireId, hook: hook.name, chain: reason ? chain : [...chain, hook.name] };
  if (reason) {
    insertRun({ id: fireId, hookId: hook.name, event: payload.event, owner: payload.owner, payloadDigest: digestOf(base), action: "none", status: "suppressed", chain, error: reason });
    emitRun(context, fireId, hook.name, "suppressed");
    return;
  }
  const kinds = CALENDAR_ACTION_ORDER.filter((kind) => hook.action[kind]);
  // The first action's run is the fire's id, which is what a session it starts carries in its `sourceRef`.
  const firing = { payload, named, noteBehind: noteBehindFiring(db, hook, base, raw) };
  kinds.forEach((kind, index) => launch(context, { hook, kind, id: index === 0 ? fireId : newRunId() }, firing));
}

function process(context: ApiContext, raw: RawEvent): void {
  if (!calendarOn(context.getConfig())) return;
  const hooks = runnableHooks(context.getConfig())
    .map(({ hook }) => hook)
    .filter((hook) => hook.enabled !== false && hookEvents(hook).includes(raw.event));
  for (const hook of hooks) {
    try {
      fire(context, hook, raw);
    } catch (error) {
      logger.warn(`calendar hook ${hook.name} failed on ${raw.eventId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Start reacting to calendar events. Returns the way to stop. */
export function installCalendarHooks(context: ApiContext, google: Pick<GoogleSync, "onExternalChanges">, now: () => number = Date.now): () => void {
  const swept = interruptLeftoverRuns();
  if (swept > 0) logger.info(`calendar hooks: marked ${swept} run(s) left over from the previous process as interrupted`);
  const queue: RawEvent[] = [];
  let scheduled: NodeJS.Immediate | undefined;
  const drain = (): void => {
    scheduled = undefined;
    for (const raw of queue.splice(0)) {
      try {
        process(context, raw);
      } catch (error) {
        logger.warn(`calendar hooks could not process ${raw.eventId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  const enqueue = (events: RawEvent[]): void => {
    if (events.length === 0 || !calendarOn(context.getConfig())) return;
    queue.push(...events);
    scheduled ??= setImmediate(drain);
  };
  const stops = [
    onCalendarChanges((set) => enqueue(eventsOfSet(set))),
    onDeadlineChanges((owner, moves, causes) => enqueue([atRiskEvent(owner, new Date(now()).toISOString(), moves, causes)])),
    google.onExternalChanges((owner, cause) => enqueue([syncedEvent(owner, new Date(now()).toISOString(), cause)])),
  ];
  return () => {
    for (const stop of stops) stop();
    if (scheduled) clearImmediate(scheduled);
    queue.length = 0;
  };
}
