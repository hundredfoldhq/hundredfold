import { initDb } from "../shared/db.js";
import { assignWorkItem } from "../work-items/assignment.js";
import { ACCOUNT_REMOVAL_ACTOR } from "../work-items/event-log.js";
import { transition } from "../work-items/transitions.js";

/**
 * What removing a person's own employee does to the Todos it holds (call C88). A Todo in backlog or blocked comes off it, each
 * through the assignment every other change goes by, so each has its event. One in review, done or cancelled keeps it as its
 * history. One it is working on now (executing) stops the whole removal: nothing is left pointing at an employee that is gone, and
 * nothing is taken off while one cannot be.
 */

interface Held {
  id: string;
  status: string;
}

const held = (employee: string): Held[] =>
  initDb().prepare("SELECT id, status FROM work_items WHERE assignee = ? ORDER BY id").all(employee) as Held[];

/** The Todos it is working on now. */
export const workingOn = (employee: string): string[] => held(employee).filter((todo) => todo.status === "executing").map((todo) => todo.id);

/** The words of a refusal that names them. */
export const workingWords = (displayName: string, todos: readonly string[]): string =>
  `${displayName} is working on ${todos.join(", ")} now. Stop that chat or wait for it to finish, then remove it.`;

/**
 * Takes it off every Todo in backlog or blocked: the ids, or the id that stopped it. All or none: one that cannot be taken off
 * (it changed under the request, say) puts back the ones before it, so that nothing is left unassigned while the employee stays.
 */
export function takeOffTodos(employee: string, actor: string): { taken: string[] } | { failed: string } {
  const todos = held(employee).filter((one) => one.status === "backlog" || one.status === "blocked");
  let stopped = "";
  const all = initDb().transaction((): string[] => {
    const taken: string[] = [];
    for (const todo of todos) {
      stopped = todo.id;
      assignWorkItem(todo.id, null, null, actor);
      taken.push(todo.id);
    }
    return taken;
  });
  try {
    return { taken: all() };
  } catch {
    return { failed: stopped };
  }
}

/**
 * For an account that is removed (call C88), once the employee's sessions have stopped: each Todo it was working on goes back to backlog,
 * "not now", the one status an assignee can be taken off in from executing. The move is the account removal's own (`ACCOUNT_REMOVAL_ACTOR`),
 * which raises the reconciler's evidence floor: the run it stopped is interrupted, and without the floor the next reconcile would read that
 * attempt and block the Todo. Returns the id that could not be moved, if any.
 */
export function standDown(employee: string): { failed: string } | undefined {
  for (const id of workingOn(employee)) {
    try {
      transition(id, "backlog", ACCOUNT_REMOVAL_ACTOR, { agent: true, detail: { reason: "the employee was removed with its person's account" } });
    } catch {
      return { failed: id };
    }
  }
  return undefined;
}
