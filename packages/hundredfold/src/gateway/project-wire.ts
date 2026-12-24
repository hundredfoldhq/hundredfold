import { listProjects, type ProjectSummary } from "../work-items/projects.js";

/** A project as the project routes answer it (specs/018-todo-projects/contracts/http.md). */
export function projectWire({ id, ref, department, slug, name, description, archived, archivedAt, openTodos, todos }: ProjectSummary) {
  return { id, ref, department, slug, name, description, archived, archivedAt, openTodos, todos };
}

/** A project as a department's row, a list of one department and a refused ref name it. */
export interface DepartmentProject {
  ref: string;
  name: string;
  description: string | null;
  openTodos: number;
}

const brief = ({ ref, name, description, openTodos }: ProjectSummary): DepartmentProject => ({ ref, name, description, openTodos });

export const departmentProjects = (department: string): DepartmentProject[] => listProjects({ department }).map(brief);

/** Every department's projects, read once for a listing of departments. */
export function projectsByDepartment(): Map<string, DepartmentProject[]> {
  const found = new Map<string, DepartmentProject[]>();
  for (const project of listProjects()) {
    const list = found.get(project.department) ?? [];
    list.push(brief(project));
    found.set(project.department, list);
  }
  return found;
}
