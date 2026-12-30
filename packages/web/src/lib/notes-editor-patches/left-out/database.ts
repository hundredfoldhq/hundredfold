/** Stands in for the database block, which a note does not have. What still names it finds nothing to act on. */

/** The blocks that can be turned into a database: none, so it is never offered. */
export const DATABASE_CONVERT_WHITE_LIST: string[] = []

export const convertToDatabase = () => {}

/** What is selected inside a database. There is never one, so no selection is of this kind. */
export class DatabaseSelection {
  static type = 'database'
}
