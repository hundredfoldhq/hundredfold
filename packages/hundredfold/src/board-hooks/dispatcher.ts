import type { ApiContext } from "../gateway/api.js";
import { runnableHooks, hookEvents, type BoardHookConfig, type BoardHookEvent, type TodoHookEvent } from "../shared/board-hooks-config.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { setBoardEventListener } from "../work-items/board-event-tap.js";
import { getWorkItem, type WorkItemEvent } from "../work-items/store.js";
import { standingOf } from "../calendar/causes.js";
import { causeInSeries } from "../calendar/hooks/actor.js";
import { dispatchRefusal } from "../calendar/privacy/dispatch-refusal.js";
import { employeeStanding } from "../calendar/privacy/personal-employees.js";
import { privateBoardOfTodo } from "../calendar/privacy/readable.js";
import { stopHookCommands } from "./command-action.js";
import { boardEventNames } from "./events.js";
import { fireHook, recordFailure } from "./fire.js";
import { buildBasePayload, type TodoPlace } from "./payload.js";
import { interruptLeftoverRuns } from "./run-store.js";
import type { BasePayload } from "./types.js";

let installed: ApiContext | null = null;
/** An event waiting its turn, with the Todo's place in its tree as it was written: a move right after must not change what `level` sees. */
interface Queued {
  event: WorkItemEvent;
  place: TodoPlace | undefined;
}

const queue: Queued[] = [];
let drainScheduled = false;

/** The enabled, runnable hooks that subscribe to `name`, read from the live config. */
function hooksFor(context: ApiContext, name: BoardHookEvent): BoardHookConfig[] {
  return runnableHooks(context.getConfig())
    .map(({ hook }) => hook)
    .filter((hook) => hook.enabled !== false && hookEvents(hook).includes(name));
}

/**
 * On a private board a hook may only do what gives the Todo to someone on the board: start an employee who is on it
 * (FR-070, FR-073). A command or a connector message would carry the Todo outside, so neither runs, and on a personal
 * board no hook does anything. What is held back leaves no run row: the log would name the Todo.
 */
function allowedFor(todoId: string, hooks: BoardHookConfig[]): BoardHookConfig[] {
  const db = initDb();
  const item = getWorkItem(todoId);
  if (!item) return hooks;
  const onPrivateBoard = privateBoardOfTodo(db, item) !== undefined;
  // A hook that starts a person's own employee is held to the rule for them wherever the Todo is (call C83): only on that
  // person's own personal board, and never on a shared Todo, which would hand it to whoever wrote the hook.
  const startsPersonal = (hook: BoardHookConfig): boolean =>
    !!hook.action.spawn && employeeStanding(db, hook.action.spawn.employee).kind !== "ordinary";
  if (!onPrivateBoard) return hooks.filter((hook) => !startsPersonal(hook) || !dispatchRefusal(db, item, hook.action.spawn!.employee, { kind: "hook" }));
  return hooks.flatMap(({ action, ...hook }) =>
    action.spawn && !dispatchRefusal(db, item, action.spawn.employee, { kind: "hook" }) ? [{ ...hook, action: { spawn: action.spawn } }] : []);
}

/** A write inside a transaction that later rolled back left no row: it fires nothing. */
function rowExists(eventId: string): boolean {
  return initDb().prepare("SELECT 1 FROM work_item_events WHERE id = ?").get(eventId) !== undefined;
}

interface Evaluated {
  base: BasePayload;
  /** The hooks upstream of the event. */
  chain: string[];
}

/** The shared payload and loop-guard chain for an event, or null when its Todo is gone or a board member made the write. */
function evaluate({ event, place }: Queued, name: BoardHookEvent): Evaluated | null {
  const base = buildBasePayload(event, name, place);
  // Members start, wake and steer no agent: nothing a member does fires a hook. Keyed on the resolved
  // actor, never on the raw event actor (the created event records the source there, not the user).
  // What a calendar run writes is judged by whoever the run was for, and what time does to a repeating Todo's by
  // whoever set it to repeat (calendar/causes.ts).
  const { memberOnly, chain } = standingOf(base ? [causeInSeries(event) ?? base.actor] : []);
  return base && !memberOnly ? { base, chain } : null;
}

function processEvent(context: ApiContext, queued: Queued): void {
  const { event } = queued;
  const names = boardEventNames(event);
  if (names.length === 0 || !rowExists(event.id)) return;
  for (const name of names) processNamed(context, queued, name);
}

function processNamed(context: ApiContext, queued: Queued, name: TodoHookEvent): void {
  const { event } = queued;
  const hooks = allowedFor(event.workItemId, hooksFor(context, name));
  if (hooks.length === 0) return;
  let evaluated: Evaluated | null;
  try {
    evaluated = evaluate(queued, name);
  } catch (error) {
    for (const hook of hooks) recordFailure(context, { hook: hook.name, event: name, eventId: event.id, todoId: event.workItemId }, error);
    return;
  }
  if (!evaluated) return;
  for (const hook of hooks) {
    try {
      fireHook(context, hook, evaluated.base, evaluated.chain);
    } catch (error) {
      logger.warn(`board hook ${hook.name} failed on ${event.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function drain(): void {
  drainScheduled = false;
  const context = installed;
  const batch = queue.splice(0);
  if (!context) return;
  for (const queued of batch) {
    try {
      processEvent(context, queued);
    } catch (error) {
      logger.warn(`board hooks could not process ${queued.event.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The tap's listener: take the event off the write path and handle it on the next turn of the loop. */
function enqueue(event: WorkItemEvent): void {
  if (!installed || boardEventNames(event).length === 0) return;
  queue.push({ event, place: getWorkItem(event.workItemId) });
  if (drainScheduled) return;
  drainScheduled = true;
  setImmediate(drain);
}

/** Start reacting to board events. Also the boot step that marks a previous process's running rows interrupted. */
export function installBoardHooks(context: ApiContext): void {
  installed = context;
  const swept = interruptLeftoverRuns();
  if (swept > 0) logger.info(`board hooks: marked ${swept} run(s) left over from the previous process as interrupted`);
  setBoardEventListener(enqueue);
}

/** Stop reacting, drop what has not been handled, and end commands still running. */
export function stopBoardHooks(): void {
  setBoardEventListener(null);
  installed = null;
  queue.length = 0;
  stopHookCommands();
}
