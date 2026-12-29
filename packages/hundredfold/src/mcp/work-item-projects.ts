/**
 * What a Todo tool's answer says of projects (specs/018-todo-projects/contracts/mcp.md): wherever the gateway's answer
 * names a Todo's project it is given as its ref, and there is no key at all for a Todo in none, so that a company with
 * no projects reads as before. `get_work_item` alone keeps the whole object.
 */

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

const refOf = (project: unknown): string | undefined => (project as { ref?: string } | null | undefined)?.ref;

/** A row of a Todo naming its project by ref, or not at all. */
export function withProjectRef(row: Row): Row {
  const { project, ...rest } = row;
  const ref = refOf(project);
  return ref ? { ...rest, project: ref } : rest;
}

function treeNode(node: Row): Row {
  const named = withProjectRef(node);
  return Array.isArray(node.children) ? { ...named, children: (node.children as Row[]).map(treeNode) } : named;
}

const hasRoot = (tree: unknown): tree is Row & { root: Row } => isRow(tree) && isRow(tree.root);

/** The `project` beside an answer: a move's `{ from, to }` by ref, or one Todo's own object, left as it is. */
function answerProject(project: unknown): unknown {
  if (!isRow(project)) return undefined;
  if (!("from" in project)) return project;
  const move = { from: refOf(project.from) ?? null, to: refOf(project.to) ?? null };
  return move.from || move.to ? move : undefined;
}

/** A tool's answer with its projects named the one way: on the Todo it wrote, on a tree's nodes, and beside it. */
export function namedProjects(result: unknown): unknown {
  if (!isRow(result)) return result;
  const { project, ...rest } = result;
  const beside = answerProject(project);
  return {
    ...rest,
    ...(beside === undefined ? {} : { project: beside }),
    ...(isRow(result.workItem) ? { workItem: withProjectRef(result.workItem) } : {}),
    ...(hasRoot(result.tree) ? { tree: { ...result.tree, root: treeNode(result.tree.root) } } : {}),
  };
}
