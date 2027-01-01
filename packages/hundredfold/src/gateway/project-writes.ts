import type { TextWriters } from "../notes/human/authors.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { DepartmentArchivedError } from "../work-items/department-archive.js";
import { archiveProject, createProject, getProject, unarchiveProject, updateProject } from "../work-items/projects.js";
import { projectErrorAnswer } from "./project-ref-request.js";
import { projectWire } from "./project-wire.js";

/**
 * The writes of a department's projects, from a request's body to its answer. Who may ask is the route's business:
 * the operator's (projects-api.ts) and a board member's (accounts/member-projects.ts) both come here.
 */

export interface ProjectAnswer {
  status: number;
  body: unknown;
}

type Body = Record<string, unknown>;

const refused = (error: string, code?: string): ProjectAnswer => ({ status: 400, body: { error, ...(code ? { code } : {}) } });

/** Why the body cannot be read: a field the route does not take, or a name or description that is not text. */
function bodyRefusal(body: Body, allowed: readonly string[]): ProjectAnswer | undefined {
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra !== undefined) return refused(`Unsupported field: ${extra}`);
  if (body.name !== undefined && typeof body.name !== "string") return refused("name must be a string", "project_invalid_name");
  if (body.description !== undefined && body.description !== null && typeof body.description !== "string") {
    return refused("description must be a string or null", "project_invalid_description");
  }
  return undefined;
}

/** Run a store write and tell the listeners, who learn the project's id and department and never its name. */
function written(emit: GatewayEmit | undefined, action: string, status: number, write: () => string): ProjectAnswer {
  try {
    const project = getProject(write())!;
    emit?.("company:changed", { entity: "project", action, id: project.id, department: project.department });
    return { status, body: projectWire(project) };
  } catch (err) {
    if (err instanceof DepartmentArchivedError) return { status: 409, body: { error: err.message, code: err.code, department: err.department } };
    const answer = projectErrorAnswer(err);
    if (!answer) throw err;
    return answer;
  }
}

export function createFromBody(emit: GatewayEmit | undefined, department: string, body: Body, createdBy: string, writers: TextWriters): ProjectAnswer {
  const problem = bodyRefusal(body, ["name", "description"]);
  if (problem) return problem;
  const { name = "", description } = body as { name?: string; description?: string | null };
  return written(emit, "created", 201, () => createProject({ department, name, description, createdBy, writers }).id);
}

export function updateFromBody(emit: GatewayEmit | undefined, id: string, body: Body, writers: TextWriters): ProjectAnswer {
  const problem = bodyRefusal(body, ["name", "description"]);
  if (problem) return problem;
  const patch = body as { name?: string; description?: string | null };
  return written(emit, "updated", 200, () => updateProject(id, patch, writers).id);
}

export function archiveFromBody(emit: GatewayEmit | undefined, id: string, body: Body): ProjectAnswer {
  const problem = bodyRefusal(body, ["confirm"]);
  if (problem) return problem;
  if (body.confirm !== undefined && typeof body.confirm !== "boolean") return refused("confirm must be a boolean");
  return written(emit, "archived", 200, () => archiveProject(id, { confirm: body.confirm === true }).id);
}

export function unarchiveFromBody(emit: GatewayEmit | undefined, id: string, body: Body): ProjectAnswer {
  return bodyRefusal(body, []) ?? written(emit, "unarchived", 200, () => unarchiveProject(id).id);
}
