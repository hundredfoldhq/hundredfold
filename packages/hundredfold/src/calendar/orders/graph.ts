import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Who has to wait for whom, to find loops (data-model.md). Nodes are Todos and repeats, and a repeat's Todo is its repeat.
 * An edge runs from a later one to each earlier one, and from every Todo to each open sub-Todo.
 */

export class WaitGraph {
  private readonly next = new Map<string, Set<string>>();

  /** `later` waits for `earlier`. */
  add(later: string, earlier: string): void {
    const known = this.next.get(later);
    if (known) known.add(earlier);
    else this.next.set(later, new Set([earlier]));
  }

  /** The way `from` already waits for `to`, both ends included, or undefined when it does not. */
  path(from: string, to: string): string[] | undefined {
    const before = new Map<string, string | null>([[from, null]]);
    // Grows while it is walked, breadth first, so the way found is a shortest one.
    const queue = [from];
    for (const node of queue) {
      if (node === to) return wayTo(before, to);
      for (const next of this.next.get(node) ?? []) {
        if (before.has(next)) continue;
        before.set(next, node);
        queue.push(next);
      }
    }
    return undefined;
  }
}

function wayTo(before: ReadonlyMap<string, string | null>, end: string): string[] {
  const way: string[] = [];
  for (let node: string | null = end; node !== null; node = before.get(node) ?? null) way.unshift(node);
  return way;
}

export interface Places {
  /** A Todo's node: its repeat where it is a repeat's Todo, else itself. */
  node(id: string): string;
  /** Whether one of the two is above the other. A repeat is below the Todo it makes its Todos under. */
  above(one: string, other: string): boolean;
  /** A new graph holding only what the tree says: every Todo waits for its open sub-Todos. */
  tree(): WaitGraph;
}

const OPEN_SUB_TODOS_SQL = `SELECT id, parent_id AS parentId FROM work_items
  WHERE parent_id IS NOT NULL AND status NOT IN ('done', 'cancelled')`;

const SERIES_PARENTS_SQL = `SELECT p.series_id AS id, p.parent_id AS parentId FROM calendar_series_parents p
  JOIN calendar_series s ON s.id = p.series_id WHERE s.ended_at IS NULL`;

/** `read` once, when first asked: a company with no order and no link asks for none of this. */
function once<T>(read: () => T): () => T {
  let held: { value: T } | undefined;
  return () => (held ??= { value: read() }).value;
}

export function readPlaces(db: DatabaseType): Places {
  const occurrences = once(() => new Map(db.prepare("SELECT todo_id, series_id FROM calendar_occurrences").raw().all() as Array<[string, string]>));
  const under = once(() => db.prepare(SERIES_PARENTS_SQL).all() as Array<{ id: string; parentId: string }>);
  const repeats = once(() => new Map(under().map(({ id, parentId }) => [id, parentId])));
  const parentStatement = once(() => db.prepare("SELECT parent_id FROM work_items WHERE id = ?").pluck());
  const node = (id: string): string => occurrences().get(id) ?? id;
  const parentOf = (id: string): string | null => repeats().get(id) ?? (parentStatement().get(id) as string | null | undefined) ?? null;
  const ancestors = (id: string): Set<string> => {
    const found = new Set<string>();
    for (let at = parentOf(id); at !== null && !found.has(at); at = parentOf(at)) found.add(at);
    return found;
  };
  return {
    node,
    above: (one, other) => ancestors(one).has(other) || ancestors(other).has(one),
    tree() {
      const graph = new WaitGraph();
      const rows = db.prepare(OPEN_SUB_TODOS_SQL).all() as Array<{ id: string; parentId: string }>;
      for (const { id, parentId } of [...rows, ...under()]) {
        // A sub-Todo of one day that is another day of the same repeat waits for nothing by that.
        if (node(parentId) !== node(id)) graph.add(node(parentId), node(id));
      }
      return graph;
    },
  };
}
