import { privateBoardsCarried } from "../calendar/privacy/detect.js";
import { initDb } from "../shared/db.js";
import { findProject } from "../work-items/project-model.js";
import { projectOfTodo } from "../work-items/project-membership.js";

/**
 * What a brief says of a Todo's project (specs/018-todo-projects, FR-014): its root's, by name, with its description, as
 * paragraphs of the brief, and nothing for a Todo in none, so that brief stays as it was.
 *
 * `boards` is the private board those words are from, which the chat given the brief is marked with (specs/013, FR-078):
 * the Todo can leave that board later, and the chat keeps the words. Whoever takes the paragraphs records the mark, with
 * `recordMarks`, before the chat's first turn.
 */
export function projectBrief(todoId: string): { paragraphs: string[]; boards: string[] } {
  const db = initDb();
  const shown = projectOfTodo(todoId);
  const project = shown && findProject(db, shown.id);
  if (!shown || !project) return { paragraphs: [], boards: [] };
  return {
    paragraphs: [`Project: ${shown.name} (${shown.ref})`, ...(project.description ? [`Project description:\n${project.description}`] : [])],
    boards: privateBoardsCarried(db, { boards: [project.department] }),
  };
}
