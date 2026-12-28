import { call, config, context, startRouteHarness } from "./todo-route-harness.js";

/** The rig the project route tests share: two departments, a tool caller for any employee, and the store. */

export { call, config, context };

export interface ProjectHarness {
  registry: typeof import("../../sessions/registry.js");
  workItems: typeof import("../../work-items/store.js");
  db: import("better-sqlite3").Database;
  session(employee: string | null): { id: string; headers: Record<string, string> };
  project(department: string, name: string): Promise<{ id: string; ref: string }>;
  todo(title: string, department: string, extra?: Record<string, unknown>): Promise<string>;
}

export async function startProjectHarness(): Promise<ProjectHarness> {
  const { registry, workItems } = await startRouteHarness();
  const db = (await import("../../shared/db.js")).initDb();
  const identity = await import("../../mcp/identity.js");
  for (const slug of ["platform", "growth"]) workItems.ensureDepartmentRegistered(slug);

  /** A new session of `employee`, and the headers its tool calls carry. */
  const session = (employee: string | null) => {
    const id = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;
    return {
      id,
      headers: {
        [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
        [identity.CALLER_SESSION_HEADER]: id,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
      } as Record<string, string>,
    };
  };

  const project = async (department: string, name: string) => {
    const made = await call("POST", `/api/departments/${department}/projects`, { name });
    if (made.status !== 201) throw new Error(`no project ${name}: ${JSON.stringify(made.body)}`);
    return made.body as { id: string; ref: string };
  };

  const todo = async (title: string, department: string, extra: Record<string, unknown> = {}) => {
    const made = await call("POST", "/api/work-items", { title, department, ...extra });
    if (made.status !== 201) throw new Error(`no Todo ${title}: ${JSON.stringify(made.body)}`);
    return made.body.workItem.id as string;
  };

  return { registry, workItems, db, session, project, todo };
}
