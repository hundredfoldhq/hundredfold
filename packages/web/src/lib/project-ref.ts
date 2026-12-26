/* A ref is the written form of a place (specs/018-todo-projects): `platform:website` for a project,
 * `platform:-` for a department's Todos in no project. The gateway makes projects in a department of any name
 * ("Customer Success"), so only what follows the last colon has a shape: `-` or a project slug. */

const AFTER_COLON = /^(?:-|[a-z0-9][a-z0-9-]{0,39})$/

export const isProjectRef = (text: string): boolean => {
  const colon = text.lastIndexOf(":")
  return colon > 0 && AFTER_COLON.test(text.slice(colon + 1))
}

/** The department half of a ref: everything before its last colon. */
export const refDepartment = (ref: string): string => ref.slice(0, ref.lastIndexOf(":"))

/** The ref for a department's Todos in no project. */
export const noProjectRef = (department: string): string => `${department}:-`
