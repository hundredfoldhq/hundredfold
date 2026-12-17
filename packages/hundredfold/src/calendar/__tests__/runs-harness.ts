import { vi } from "vitest";
import type { Session, HundredfoldConfig } from "../../shared/types.js";
import type { SpawnSessionInput, SpawnSessionOutcome } from "../../gateway/spawn-session.js";
import type { CalendarRuns, CalendarRunsOptions } from "../runs/service.js";
import { config, home } from "../../gateway/__tests__/todo-route-harness.js";
import { call, calendar, expectStatus, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * A gateway with the calendar on and a scheduler whose sessions are only rows: no engine is started. A test sets what
 * the instance allows and what the engine does, then speaks for the run's session itself.
 */

export { home };

export interface RunsHarness {
  db: Awaited<ReturnType<typeof startCalendar>>["db"];
  registry: Awaited<ReturnType<typeof startCalendar>>["registry"];
  repair: Awaited<ReturnType<typeof startCalendar>>["repair"];
  context: Awaited<ReturnType<typeof startCalendar>>["context"];
  runs: CalendarRuns;
  /** Every session a run asked for, the newest last. */
  spawned: Array<{ input: SpawnSessionInput; session: Session }>;
  stopped: string[];
  told: string[];
  announced: string[];
}

/** What the tests change between cases. */
export const settings = {
  calendar: {} as NonNullable<HundredfoldConfig["calendar"]>,
  spawn: "started" as "started" | "refused" | "undispatched",
  /** The model claude is configured with. */
  model: "opus",
  /** What happens while a calendar is brought up to date before a run: where a test changes a setting under a run that has begun. */
  beforeRun: undefined as ((owner: string) => void | Promise<void>) | undefined,
};

export function resetSettings(): void {
  settings.calendar = { ...calendar };
  settings.spawn = "started";
  settings.model = "opus";
  settings.beforeRun = undefined;
}
resetSettings();

/** Runs only go on claude or opencode, so those are what this instance has. */
export const runConfig = (): HundredfoldConfig => ({
  ...config(),
  engines: { ...config().engines, default: "claude", claude: { ...config().engines.claude, model: settings.model } },
  calendar: settings.calendar,
});

export async function startRuns(options: Partial<CalendarRunsOptions> = {}): Promise<RunsHarness> {
  const harness = await startCalendar();
  const { CalendarRuns: Runs } = await import("../runs/service.js");
  (harness.context as { getConfig: () => HundredfoldConfig }).getConfig = runConfig;
  const spawned: RunsHarness["spawned"] = [];
  const stopped: string[] = [];
  const told: string[] = [];
  const announced: string[] = [];

  const spawn = async (input: SpawnSessionInput): Promise<SpawnSessionOutcome> => {
    if (settings.spawn === "refused") return { ok: false, error: "no such model" };
    const session = harness.registry.createSession({
      engine: input.engine as string,
      model: input.model as string | undefined,
      source: input.provenance!.source,
      sourceRef: input.provenance!.sourceRef,
      sessionKey: input.provenance!.sourceRef,
      employee: input.employee ?? undefined,
    } as never);
    input.onCreated?.(session.id);
    spawned.push({ input, session });
    return { ok: true, session, dispatched: settings.spawn === "started" };
  };

  const runs = new Runs({
    config: () => harness.context.getConfig(),
    repair: () => harness.repair,
    spawn,
    stopSession: (sessionId) => void stopped.push(sessionId),
    announce: (todoId) => void announced.push(todoId),
    notify: (message) => void told.push(message),
    beforeRun: async (owner) => { await settings.beforeRun?.(owner); },
    now: () => Date.now(),
    // Long enough that no test sees a run it did not ask for.
    quietMs: 60_000,
    ...options,
  });
  harness.context.calendarRuns = runs;
  runs.start();
  return { db: harness.db, registry: harness.registry, repair: harness.repair, context: harness.context, runs, spawned, stopped, told, announced };
}

export async function stopRuns(harness: RunsHarness): Promise<void> {
  harness.runs.stop();
  harness.context.calendarRuns = undefined;
  await stopCalendar();
}

/** Forget every run and what is owed, so the next test starts clean. */
export function emptyRuns(harness: RunsHarness): void {
  harness.db.prepare("DELETE FROM calendar_runs").run();
  harness.db.prepare("DELETE FROM calendar_causes").run();
  harness.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
  harness.spawned.length = 0;
  harness.stopped.length = 0;
  harness.told.length = 0;
  harness.announced.length = 0;
  harness.runs.stop();
  harness.runs.start();
  resetSettings();
}

/** Headers that prove a caller is this session, as its MCP tools send them. */
export async function asSession(sessionId: string): Promise<Record<string, string>> {
  const identity = await import("../../mcp/identity.js");
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId)!,
  };
}

/** These routes tell a body from none by its length, which the harness does not set. */
export const sized = { "content-length": "1" };

export async function contextOf(sessionId: string) {
  return expectStatus(call("POST", "/api/calendar/run-turn/context", {}, await asSession(sessionId)), 200);
}

export async function submitAs(sessionId: string, body: unknown, status = 200) {
  return expectStatus(call("POST", "/api/calendar/run-turn/submit", body, await asSession(sessionId)), status);
}

export const readRuns = async (query = "") => (await expectStatus(call("GET", `/api/calendar/runs${query}`), 200)).runs as Array<Record<string, any>>;

/** Fire a run now and return its session. */
export async function fireRun(harness: RunsHarness, owner = "@operator"): Promise<{ runId: string; sessionId: string }> {
  const result = await harness.runs.fire(owner, "manual");
  if (!result || !("runId" in result)) throw new Error(`no run started: ${JSON.stringify(result)}`);
  return { runId: result.runId, sessionId: harness.spawned.at(-1)!.session.id };
}

export { vi };

/** What a scripted run does: submit the change set the context proposes, as it stands. */
export function proposedChanges(told: { proposal: { adds: any[]; moves: any[]; removes: any[] } }) {
  const { adds, moves, removes } = told.proposal;
  return [
    ...removes.map((item) => ({ op: "remove", todoId: item.todoId, blockId: item.blockId, why: item.reason })),
    ...moves.map((item) => ({ op: "move", todoId: item.todoId, blockId: item.blockId, start: item.start, end: item.end, why: item.reason })),
    ...adds.filter((item) => item.source === "placer").map((item) => ({ op: "place", todoId: item.todoId, start: item.start, end: item.end, why: item.reason })),
  ];
}
