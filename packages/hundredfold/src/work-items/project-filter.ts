/** The `project` list filter as one WHERE condition, however many refs are named (specs/018-todo-projects, R10). */

const marks = (values: readonly string[]): string => values.map(() => "?").join(", ");

/*
 * Both halves below are shaped for a large board (SC-007: within 1.5 times a department column over 10,000 Todos).
 * A ref is computed from two columns, so SQLite cannot search for it and would otherwise walk every membership:
 * `CROSS JOIN` holds the few projects as the outer loop, and each one's Todos are found by the index on the project.
 */

/** Roots in a named project. */
const inNamed = (count: readonly string[]): string =>
  `SELECT r.id FROM projects p
     CROSS JOIN work_item_projects m ON m.project_id = p.id
     CROSS JOIN work_items r ON r.id = m.work_item_id AND r.department = p.department
    WHERE p.department || ':' || p.slug IN (${marks(count)})
      AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.slug = p.department || ':' || p.slug)`;

/**
 * Roots in no project. A root's membership counts only while the two agree on the department, so the join asks that and
 * the rows that found no project are the ones in none. The departments are judged once, not once for each of their Todos.
 */
const inNone = (count: readonly string[]): string =>
  `SELECT r.id FROM work_items r
     LEFT JOIN work_item_projects m ON m.work_item_id = r.id
     LEFT JOIN projects p ON p.id = m.project_id AND p.department = r.department
    WHERE r.parent_id IS NULL AND p.id IS NULL
      AND r.department IN (SELECT column1 FROM (VALUES ${count.map(() => "(?)").join(", ")})
        WHERE NOT EXISTS (SELECT 1 FROM departments d WHERE d.slug = column1 || ':-'))`;

/**
 * Todos whose root is in any of the refs: `<department>:<slug>` a project, `<department>:-` that department's Todos
 * in none. Matched through the root, so sub-Todos come along. A ref that names nothing matches nothing, and a ref
 * that is a department's own name is that department's, never a project's.
 */
export function projectFilterCondition(refs: readonly string[]): { sql: string; values: string[] } {
  const none = refs.filter((ref) => ref.endsWith(":-")).map((ref) => ref.slice(0, -2));
  const named = refs.filter((ref) => !ref.endsWith(":-"));
  const roots = [...(named.length > 0 ? [inNamed(named)] : []), ...(none.length > 0 ? [inNone(none)] : [])];
  if (roots.length === 0) return { sql: "0", values: [] };
  return { sql: `work_items.root_id IN (${roots.join(" UNION ALL ")})`, values: [...named, ...none] };
}
