/**
 * A gateway with memory on, driven over real HTTP: the whole request handler, so that the gates ahead of the memory
 * routes are part of every answer. All names are invented.
 *
 *   support, platform   open departments, each with one employee
 *   walled              a scoped department
 *   vault               made private by a test
 *
 */
import fs from "node:fs";
import path from "node:path";
import type { BoardHarness, BoardReply } from "../../accounts/__tests__/board-harness.js";
import type { Owner } from "../../accounts/__tests__/operator-world.js";
import type { Session } from "../../shared/types.js";

export interface MemoryWorld {
  h: BoardHarness;
  /** A signed-in owner's browser. */
  op: Owner;
  /** A capability-bound request made as a session. */
  as(sessionId: string, method: string, url: string, body?: unknown): Promise<BoardReply>;
  /** A request by the signed-in owner. */
  person(method: string, url: string, body?: unknown): Promise<BoardReply>;
  /** The gateway's bearer token and nothing else. */
  bare(method: string, url: string, body?: unknown): Promise<BoardReply>;
  headersOf(sessionId: string): Record<string, string>;
  session(employee: string | null, extra?: Record<string, unknown>): Session;
  todo(department: string | null, extra?: Record<string, unknown>): string;
  /** A session dispatched on a new Todo of the department, as dispatch links it, with its first turn started. */
  working(employee: string | null, department: string | null): Promise<{ session: Session; todo: string }>;
  /** Write as the session and answer the new entry's id. */
  write(sessionId: string, text: string, extra?: Record<string, unknown>): Promise<string>;
  refusals(): Array<{ store: string | null; target: string | null; rule: string; entry_id: string | null; detail: string | null }>;
  reset(): void;
}

function file(home: string, relative: string, lines: string[]): void {
  const at = path.join(home, relative);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, `${lines.join("\n")}\n`);
}

function writeOrg(home: string): void {
  for (const [department, name] of [["support", "support-agent"], ["platform", "platform-agent"], ["walled", "walled-agent"], ["vault", "vault-agent"]]) {
    file(home, path.join("org", department!, `${name}.yaml`), [
      `name: ${name}`, `displayName: ${name!.toUpperCase()}`, `department: ${department}`, "rank: employee", "engine: claude", "model: sonnet", "persona: test agent",
    ]);
  }
  file(home, path.join("org", "walled", "department.yaml"), ["name: walled", "scope: scoped"]);
}

export const MEMORY_CONFIG = { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } };

export async function startMemoryWorld(): Promise<MemoryWorld> {
  // The board rig's modules set a home of their own as they load, so the roster is written after them.
  const world = await import("../../accounts/__tests__/operator-world.js");
  writeOrg(process.env.HUNDREDFOLD_HOME!);
  const h = await world.startWorld();
  h.context.config.memory = MEMORY_CONFIG;
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  refreshOrg(h.context.getConfig());
  const store = await import("../../work-items/store.js");
  const { pinMemoryTodo } = await import("../pin.js");
  for (const slug of ["support", "platform", "walled", "vault"]) store.ensureDepartmentRegistered(slug);
  const registry = await import("../../sessions/registry.js");
  const identity = await import("../../mcp/identity.js");
  const op = await world.makeOwner(h, "olive@example.test");
  // Whose the tests' "somebody else's" personal boards are (`user:somebody`): a store of an account that is gone takes nothing.
  h.db.prepare(`INSERT INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at)
    VALUES ('somebody', 'somebody@example.test', 'Somebody', 'member', 'active', '2026-01-01', 'test', '2026-01-01')`).run();

  const headersOf = (sessionId: string) => ({
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
  });
  const body = (value: unknown) => (value === undefined ? {} : { body: value });
  const as: MemoryWorld["as"] = (sessionId, method, url, value) => h.request(method, url, { bearer: true, headers: headersOf(sessionId), ...body(value) });
  const session: MemoryWorld["session"] = (employee, extra = {}) =>
    registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee, ...extra } as never);
  const todo: MemoryWorld["todo"] = (department, extra = {}) =>
    store.createWorkItem({ title: `todo ${Math.random().toString(36).slice(2, 8)}`, ...(department ? { department } : {}), ...extra } as never).id;

  return {
    h, op, as, headersOf, session, todo,
    person: (method, url, value) => world.asOwner(h, op, method, url, value),
    bare: (method, url, value) => h.request(method, url, { bearer: true, ...body(value) }),
    async working(employee, department) {
      const made = session(employee);
      const item = todo(department);
      store.linkSession(item, made.id, "operator", "execute", { via: "dispatch" });
      pinMemoryTodo(h.context.getConfig(), made.id);
      return { session: registry.getSession(made.id)!, todo: item };
    },
    async write(sessionId, text, extra = {}) {
      const reply = await as(sessionId, "POST", "/api/memory/entries", { text, ...extra });
      if (reply.status !== 201) throw new Error(`write refused: ${reply.status} ${reply.text}`);
      return reply.body.id as string;
    },
    refusals: () => h.db.prepare("SELECT store, target, rule, entry_id, detail FROM memory_activity WHERE action = 'refused' ORDER BY id").all() as never,
    reset() {
      for (const table of ["memory_stores", "memory_entries", "memory_activity", "memory_index_jobs", "session_memory_scope",
        "board_privacy", "board_employee_grants", "session_requesters", "session_private_marks", "work_item_projects", "projects"]) h.db.exec(`DELETE FROM ${table}`);
    },
  };
}
