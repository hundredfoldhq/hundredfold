import { initDb } from "../shared/db.js";
import { findProject } from "../work-items/project-model.js";
import { projectOfTodo } from "../work-items/project-membership.js";

/**
 * What a brief says of a Todo's project (specs/018-todo-projects, FR-014): its root's, by name, with its description, as
 * paragraphs of the brief, and nothing for a Todo in none, so that brief stays as it was. A brief is written for a session
 * that has passed the refusals to be given the Todo (a private board's and a scoped department's among them), so the
 * project goes exactly where the Todo does.
 */
export function projectBrief(todoId: string): string[] {
  const project = projectOfTodo(todoId);
  if (!project) return [];
  const description = findProject(initDb(), project.id)?.description;
  return [`Project: ${project.name} (${project.ref})`, ...(description ? [`Project description:\n${description}`] : [])];
}
