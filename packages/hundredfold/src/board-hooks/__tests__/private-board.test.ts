import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempHome } from "./db-fixtures.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/** A hook on a private board's Todo (FR-070, FR-073): only a spawn of an employee on the board runs, and on a personal
 *  board nothing does. What is held back leaves no run row, which would name the Todo. */

useTempHome("hundredfold-board-hooks-private-");

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

let store: typeof import("../../work-items/store.js");
let runs: typeof import("../run-store.js");
let transitions: typeof import("../../work-items/transitions.js");
let hooks: typeof import("../index.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
const sent: string[] = [];
let config: { hooks?: unknown[] } = {};
const context = {
  getConfig: () => config,
  emit: () => {},
  connectors: new Map([["chat", { capabilities: {}, sendMessage: async (_t: unknown, text: string) => { sent.push(text); } }]]),
} as never;

const spawn = (name: string, employee: string) =>
  ({ name, event: "todo.status_changed", match: { to: "in_review" }, action: { spawn: { employee, prompt: "look at {{todo.id}}" } } });
const notify = { name: "tell", event: "todo.status_changed", match: { to: "in_review" }, action: { notify: { connector: "chat", channel: "c", text: "{{todo.title}}" } } };

beforeAll(async () => {
  store = await import("../../work-items/store.js");
  runs = await import("../run-store.js");
  transitions = await import("../../work-items/transitions.js");
  hooks = await import("../index.js");
  db = (await import("../../shared/db.js")).initDb();
});
beforeEach(() => {
  clearPrivacy(db);
  db.prepare("DELETE FROM board_hook_runs").run();
  sent.length = 0;
  spawnMock.mockReset();
  spawnMock.mockResolvedValue({ ok: true, dispatched: true, session: { id: "spawned-1" } });
  config = { hooks: [spawn("member", "insider"), spawn("outsider", "route-worker"), notify] };
  hooks.installBoardHooks(context);
});
afterEach(() => hooks.stopBoardHooks());
afterAll(() => hooks.stopBoardHooks());

async function review(): Promise<string> {
  const id = store.createWorkItem({ title: "walrus", department: "household" }).id;
  transitions.transition(id, "executing", "operator", { human: true, manual: true });
  transitions.transition(id, "in_review", "operator");
  await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
  return id;
}
const ran = () => runs.listRuns({ limit: 50 }).runs.map((run) => run.hook).sort();
const spawned = () => spawnMock.mock.calls.map((call) => call[1] as { employee?: unknown; prompt: string; onCreated(sessionId: string): void });

describe("board hooks and private boards", () => {
  it("run as configured on a board that is not private", async () => {
    await review();
    expect(ran()).toEqual(["member", "outsider", "tell"]);
  });

  it("dispatch nobody on a personal board, and leave no trace", async () => {
    makePrivate(db, "household", { personalOwner: "@operator" });
    grantEmployee(db, "household", "insider");
    await review();
    expect([spawnMock.mock.calls.length, ran(), sent]).toEqual([0, [], []]);
  });

  it("spawn only an employee on a private board, told that it is private", async () => {
    makePrivate(db, "household");
    grantEmployee(db, "household", "insider");
    await review();
    expect([ran(), sent]).toEqual([["member"], []]);
    expect(spawned()).toHaveLength(1);
    expect(spawned()[0].prompt).toMatch(/^PRIVATE BOARD "household"/);
  });

  it("mark the session with the private board as it is created, and no session on an open one", async () => {
    const marks = (sessionId: string) => db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(sessionId);
    config = { hooks: [spawn("member", "insider")] };
    await review();
    spawned()[0].onCreated("on-open-board");
    makePrivate(db, "household");
    grantEmployee(db, "household", "insider");
    await review();
    spawned()[1].onCreated("on-private-board");
    expect([marks("on-open-board"), marks("on-private-board")]).toEqual([[], ["household"]]);
  });

  it("start a person's own employee on that person's personal board, and nowhere else", async () => {
    const { setEmployeeDepartmentResolver } = await import("../../work-items/department-scope.js");
    const { recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
    setEmployeeDepartmentResolver((name) => (name === "planner" ? "household" : undefined));
    try {
      makePrivate(db, "household", { personalOwner: "@operator" });
      recordPersonalEmployee(db, { employee: "planner", department: "household", person: "@operator", fingerprint: "f" });
      config = { hooks: [spawn("own", "planner"), spawn("outsider", "route-worker")] };
      hooks.installBoardHooks(context);
      await review();
      expect(ran()).toEqual(["own"]);
      expect(spawned().map((call) => call.employee)).toEqual(["planner"]);
      // On a Todo of an open board the same hook starts nobody: it would hand the person's employee to whoever wrote the hook.
      clearPrivacy(db);
      db.prepare("DELETE FROM board_hook_runs").run();
      spawnMock.mockClear();
      recordPersonalEmployee(db, { employee: "planner", department: "household", person: "@operator", fingerprint: "f" });
      makePrivate(db, "household", { personalOwner: "@operator" });
      const open = store.createWorkItem({ title: "open", department: "platform" }).id;
      transitions.transition(open, "executing", "operator", { human: true, manual: true });
      transitions.transition(open, "in_review", "operator");
      await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
      expect(ran()).toEqual(["outsider"]);
    } finally {
      setEmployeeDepartmentResolver(null);
    }
  });
});
