import type { Database as DatabaseType, Statement } from "better-sqlite3";

const held = new WeakMap<DatabaseType, Map<string, Statement>>();

/**
 * One prepared statement for each text on a database, for the writes a placement does once for every block it changes:
 * preparing them again costs more than running them. Only for a fixed text, and not one a caller sets `pluck` or `raw` on
 * differently from the others.
 */
export function prepared(db: DatabaseType, sql: string): Statement {
  let own = held.get(db);
  if (!own) held.set(db, own = new Map());
  let statement = own.get(sql);
  if (!statement) own.set(sql, statement = db.prepare(sql));
  return statement;
}
