/* A ref is the written form of a place (specs/018-todo-projects): `platform:website` for a project,
 * `platform:-` for a department's Todos in no project. A department slug holds no colon. */

const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9._-]+$/

export const isProjectRef = (text: string): boolean => REF.test(text)

/** The department half of a ref: everything before its last colon. */
export const refDepartment = (ref: string): string => ref.slice(0, ref.lastIndexOf(":"))

/** The ref for a department's Todos in no project. */
export const noProjectRef = (department: string): string => `${department}:-`
