import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, config, context, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/**
 * A scheduled dispatch is a start date, so setting, moving and cancelling one reach the `todo.scheduling_changed` hooks,
 * once for each change of that date and with whoever made it. The dispatch starting is `todo.dispatched`, not a scheduling change.
 */

let registry: Registry;
let workItems: WorkItems;
let identity: typeof import("../../mcp/identity.js");
let fire: typeof import("../dispatch-schedule-fire.js");
let hooks: typeof import("../../board-hooks/index.js");
let runs: typeof import("../../board-hooks/run-store.js");
const heard: string[] = [];

const tell = { name: "tell", event: "todo.scheduling_changed", action: { notify: { connector: "chat", channel: "c", text: "{{actor.kind}} {{actor.employee}} {{actor.sessionId}}" } } };
const ahead = (hours: number): string => new Date(Math.floor(Date.now() / 1000) * 1000 + hours * 3_600_000).toISOString();
const todo = (): string => workItems.createWorkItem({ title: "later", source: "human" } as never).id;
const arm = (id: string, at: string, headers?: Record<string, string>) => call("POST", `/api/work-items/${id}/dispatch`, { at }, headers);
const edit = (id: string, patch: Record<string, unknown>) =>
  call("PATCH", `/api/work-items/${id}`, { ...patch, expectedVersion: workItems.getWorkItem(id)!.version });

/** What the hook heard of one change: who made it, once for each time it ran. */
async function hears(change: () => unknown): Promise<string[]> {
  heard.length = 0;
  const reply = await change() as { status?: number } | undefined;
  if (reply?.status !== undefined) expect(reply.status).toBeLessThan(300);
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  return heard.map((text) => text.trim());
}

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
  identity = await import("../../mcp/identity.js");
  fire = await import("../dispatch-schedule-fire.js");
  hooks = await import("../../board-hooks/index.js");
  runs = await import("../../board-hooks/run-store.js");
  const connector = { capabilities: {}, sendMessage: async (_target: unknown, text: string) => { heard.push(text); } };
  hooks.installBoardHooks({ ...context, getConfig: () => ({ ...config(), hooks: [tell] }), connectors: new Map([["chat", connector]]) } as never);
}, 60_000);
afterAll(async () => {
  hooks.stopBoardHooks();
  await stopRouteHarness();
});
beforeEach(() => { heard.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe("a scheduled dispatch and the scheduling hooks", () => {
  it("is heard once whenever the start date, or whether it is a whole day, changes, and not otherwise", async () => {
    const id = todo();
    const day = ahead(72).slice(0, 10);
    const cancel = () => call("DELETE", `/api/work-items/${id}/dispatch-schedule`);
    expect({
      set: await hears(() => arm(id, ahead(2))),
      moved: await hears(() => arm(id, `${day}T00:00:00Z`)),
      madeWholeDay: await hears(() => arm(id, day)),
      sameAgain: await hears(() => arm(id, day)),
      cancelledKeepingTheDate: await hears(cancel),
      setOnTheDateItHas: await hears(() => arm(id, day)),
      movedByAnEdit: await hears(() => edit(id, { startAt: ahead(3) })),
      cancelledWithTheDate: await hears(() => edit(id, { startAt: null })),
    }).toEqual({
      set: ["operator"], moved: ["operator"], madeWholeDay: ["operator"], sameAgain: [], cancelledKeepingTheDate: [], setOnTheDateItHas: [],
      movedByAnEdit: ["operator"], cancelledWithTheDate: ["operator"],
    });
  });

  it("leaves the history as it was: the event says when and by whom, and nothing of the hooks", async () => {
    const id = todo();
    const at = ahead(2);
    await hears(() => arm(id, at));
    await hears(() => call("POST", `/api/work-items/${id}/dispatch`, {}));
    const events = workItems.listWorkItemEvents(id).filter((event) => event.kind.startsWith("dispatch_schedule"));
    expect(events.map(({ kind, detail }) => [kind, detail])).toEqual([
      ["dispatch_scheduled", { at, by: "operator" }], ["dispatch_schedule_cancelled", { at, by: "operator", reason: "dispatched now" }],
    ]);
    expect(events.every((event) => !("startMoved" in event))).toBe(true);
  });

  it("is heard when a press starts it early and clears the date, and not when its time comes", async () => {
    const [pressed, due] = [todo(), todo()];
    expect(await hears(() => arm(pressed, ahead(2)))).toHaveLength(1);
    expect(await hears(() => arm(due, ahead(2)))).toHaveLength(1);
    expect(await hears(() => call("POST", `/api/work-items/${pressed}/dispatch`, {}))).toEqual(["operator"]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(ahead(3)) });
    expect(await hears(() => { fire.fireDueDispatchSchedules(context); })).toEqual([]);
    expect(workItems.listWorkItemEvents(due).some((event) => event.kind === "dispatch_schedule_fired")).toBe(true);
  });

  it("names the session that set it, and does not run the hook that started that session", async () => {
    const session = (fields: Record<string, unknown>) => registry.createSession({ engine: "codex", employee: "route-worker", ...fields } as never).id;
    const todoOf = (sessionId: string) => workItems.createWorkItem({
      title: "its own", department: "platform", source: "session", sourceRef: `session:${sessionId}:idempotency:hooks`, createdBy: `session:${sessionId}`,
    } as never).id;
    const as = (sessionId: string) => ({
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: sessionId,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
    });
    const ordinary = session({ source: "web", sourceRef: "web:hooks" });
    expect(await hears(() => arm(todoOf(ordinary), ahead(2), as(ordinary)))).toEqual([`employee route-worker ${ordinary}`]);
    runs.insertRun({ fireId: "fire-1", hook: "tell", event: "todo.created", eventId: "wie_1", todoId: "JIN-1", action: "spawn", status: "ok", payload: {}, chain: ["tell"] });
    const started = session({ source: "hook", sourceRef: "hook:fire-1" });
    expect(await hears(() => arm(todoOf(started), ahead(3), as(started)))).toEqual([]);
    expect(runs.listRuns({ limit: 1 }).runs[0]).toMatchObject({ hook: "tell", status: "suppressed" });
  });
});
