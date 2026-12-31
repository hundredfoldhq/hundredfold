import type { Database as DatabaseType } from "better-sqlite3";
import type { PlacerSnapshot } from "../placer/types.js";
import { endOfPreview } from "./coming.js";
import type { ReadsEnd } from "./readers.js";
import { hiddenLinkId, linkId, readEdges, type Edge } from "./rows.js";

/** The orders that hold a Todo back, as a quick fix sets them aside (specs/024-calendar-order, T030). */

export interface HoldingBack {
  /** The earlier one as the placer has it. */
  earlier: string;
  /** Every order between the two, a "Blocked by" link included: setting one of them aside would change nothing. */
  orderIds: string[];
  /** The orders themselves. */
  edges: Edge[];
}

/** A Todo and, for a day of a repeat, the repeat: an order between either of the two ends is between them. */
function endsOf(db: DatabaseType, id: string): Set<string> {
  const series = db.prepare("SELECT series_id FROM calendar_occurrences WHERE todo_id = ?").pluck().get(id) as string | undefined;
  return new Set([id, endOfPreview(id), ...(series ? [series] : [])]);
}

/** A link is named by its earlier Todo only to a reader of that Todo. */
const nameOf = (edge: Edge, reads: ReadsEnd): string => {
  if (edge.kind !== "blocked_by") return edge.id;
  return reads(edge.earlier) ? linkId(edge.earlier) : hiddenLinkId(edge.createdAt);
};

export function holdingBack(db: DatabaseType, snapshot: PlacerSnapshot, todoId: string, reads: ReadsEnd): HoldingBack[] {
  const mine = (snapshot.orders ?? []).filter((order) => order.later === todoId);
  if (mine.length === 0) return [];
  const later = endsOf(db, todoId);
  const edges = readEdges(db, todoId).filter((edge) => !edge.setAside && later.has(edge.later));
  return mine.flatMap(({ earlier }) => {
    const ends = endsOf(db, earlier);
    const between = edges.filter((edge) => ends.has(edge.earlier));
    return between.length > 0 ? [{ earlier, orderIds: between.map((edge) => nameOf(edge, reads)), edges: between }] : [];
  });
}
