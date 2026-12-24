/** The `project` list filter as one WHERE condition, however many refs are named (specs/018-todo-projects, R10). */

/** A root's row is shown only while the Todo and the project agree on the department. */
const IN_A_PROJECT = `SELECT 1 FROM work_item_projects m JOIN projects p ON p.id = m.project_id
  WHERE m.work_item_id = r.id AND p.department = r.department`;

const marks = (values: readonly string[]): string => values.map(() => "?").join(", ");

/**
 * Todos whose root is in any of the refs: `<department>:<slug>` a project, `<department>:-` that department's Todos
 * in none. Matched through the root, so sub-Todos come along. A ref that names nothing matches nothing, and a ref
 * that is a department's own name is that department's, never a project's.
 */
export function projectFilterCondition(refs: readonly string[]): { sql: string; values: string[] } {
  const none = refs.filter((ref) => ref.endsWith(":-")).map((ref) => ref.slice(0, -2));
  const named = refs.filter((ref) => !ref.endsWith(":-"));
  const roots: string[] = [];
  if (named.length > 0) {
    roots.push(
      `SELECT r.id FROM projects p
         JOIN work_item_projects m ON m.project_id = p.id
         JOIN work_items r ON r.id = m.work_item_id AND r.department = p.department
        WHERE p.department || ':' || p.slug IN (${marks(named)})
          AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.slug = p.department || ':' || p.slug)`,
    );
  }
  if (none.length > 0) {
    roots.push(
      `SELECT r.id FROM work_items r
        WHERE r.parent_id IS NULL AND r.department IN (${marks(none)}) AND NOT EXISTS (${IN_A_PROJECT})
          AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.slug = r.department || ':-')`,
    );
  }
  if (roots.length === 0) return { sql: "0", values: [] };
  return { sql: `work_items.root_id IN (${roots.join(" UNION ALL ")})`, values: [...named, ...none] };
}
