import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { at, createTodo, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * `scheduleOwnerOf` and `CALENDAR_OF_TODO_SQL` are one rule written twice, because a query cannot call the function.
 * Where they differ a Todo's blocks are placed on one calendar and read from another.
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let h: Harness;
let todoSchedule: typeof import("../todo-schedule.js");
let account: typeof import("../operator-account.js");
let users: typeof import("../../accounts/users.js");
let store: typeof import("../../work-items/store.js");
let ana: string;
let ben: string;
let cat: string;
let stopSync: () => void;

beforeAll(async () => {
  h = await startCalendar();
  todoSchedule = await import("../todo-schedule.js");
  account = await import("../operator-account.js");
  users = await import("../../accounts/users.js");
  store = await import("../../work-items/store.js");
  const sync = await import("../operator-account-sync.js");
  const make = (name: string, instanceRole: "member" | "owner") =>
    users.createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  ana = make("ana", "owner");
  ben = make("ben", "owner");
  cat = make("cat", "member");
  stopSync = sync.startOperatorAccountSync({ db: () => h.db, repair: { repair: () => {}, request: () => {} }, config: () => h.context.getConfig() });
}, 60_000);
afterAll(() => {
  stopSync();
  return stopCalendar();
});
beforeEach(() => {
  for (const id of [ana, ben]) users.updateUser(h.db, id, { instanceRole: "owner", status: "active" });
  h.db.prepare("DELETE FROM calendar_operator_account").run();
});

const slot = (id: string): string => `user:${id}`;

/** The calendar of one Todo, as the function says and as the query says. */
function bothAnswers(todoId: string): [string, string] {
  const item = store.getWorkItem(todoId)!;
  const viaFunction = todoSchedule.scheduleOwnerOf(todoSchedule.readScheduleFields(h.db, todoId), item);
  const viaSql = h.db.prepare(
    `SELECT ${todoSchedule.CALENDAR_OF_TODO_SQL} FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id WHERE work_items.id = ?`,
  ).pluck().get(todoId) as string;
  return [viaFunction, viaSql];
}

describe("a Todo's calendar", () => {
  // Every way a Todo gets its calendar, against every state of the setting.
  const chosen: Array<[string, (() => string | null)]> = [["none", () => null], ["the operator", () => "@operator"], ["ana", () => slot(ana)], ["ben", () => slot(ben)], ["cat", () => slot(cat)]];
  const people: Array<[string, (() => string | null)]> = [["no person", () => null], ["the operator", () => "@operator"], ["ana", () => slot(ana)], ["ben", () => slot(ben)], ["cat", () => slot(cat)]];
  const settings: Array<[string, () => void]> = [
    ["never chosen", () => {}],
    ["unset on purpose", () => account.setOperatorAccount(h.db, null, "@operator")],
    ["ana chosen", () => account.setOperatorAccount(h.db, ana, "@operator")],
    ["ben chosen", () => account.setOperatorAccount(h.db, ben, "@operator")],
    ["ana chosen, then demoted", () => { account.setOperatorAccount(h.db, ana, "@operator"); users.updateUser(h.db, ana, { instanceRole: "member" }); }],
    ["ana chosen, then disabled", () => { account.setOperatorAccount(h.db, ana, "@operator"); users.updateUser(h.db, ana, { status: "disabled" }); }],
  ];

  it.each(settings)("is the same in the function and in the query when %s", async (_name, apply) => {
    apply();
    const answers = new Map<string, string>();
    for (const [chosenName, chosenOwner] of chosen) {
      for (const [personName, person] of people) {
        const todo = await createTodo({ title: `${chosenName} / ${personName}` });
        const { writeScheduleFields, readScheduleFields } = todoSchedule;
        if (chosenOwner()) writeScheduleFields(h.db, todo, { ...readScheduleFields(h.db, todo), owner: chosenOwner() }, at(MONDAY, "08:00"));
        if (person()) {
          const { writeTodoPerson } = await import("../../work-items/todo-people.js");
          writeTodoPerson(h.db, todo, person()!, "@operator", at(MONDAY, "08:00"));
        }
        const [viaFunction, viaSql] = bothAnswers(todo);
        expect(viaSql, `${chosenName} / ${personName}`).toBe(viaFunction);
        answers.set(`${chosenName} / ${personName}`, viaFunction);
      }
    }
    // The cases above are not all one answer, or the agreement would prove nothing.
    expect(new Set(answers.values()).size).toBeGreaterThan(2);
  });

  it("is @operator's for the chosen account, whether its calendar was chosen on the Todo or came with its person", async () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    const byPerson = await createTodo({ title: "By person" });
    const byChoice = await createTodo({ title: "By choice" });
    const { writeTodoPerson } = await import("../../work-items/todo-people.js");
    writeTodoPerson(h.db, byPerson, slot(ana), "@operator", at(MONDAY, "08:00"));
    todoSchedule.writeScheduleFields(h.db, byChoice, { ...todoSchedule.readScheduleFields(h.db, byChoice), owner: slot(ana) }, at(MONDAY, "08:00"));
    expect([bothAnswers(byPerson), bothAnswers(byChoice)]).toEqual([["@operator", "@operator"], ["@operator", "@operator"]]);
    const other = await createTodo({ title: "Another's" });
    writeTodoPerson(h.db, other, slot(ben), "@operator", at(MONDAY, "08:00"));
    expect(bothAnswers(other)).toEqual([slot(ben), slot(ben)]);
  });
});
