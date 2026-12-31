import type { TaskTabId } from "./task-tabs"

/* The section (Comments, Activity, ...) each Todo's tab was left on. The tab is built anew when it comes back, and its
 * scroll offset (components/chat/tab-scroll.tsx) means something only in the section it was read in. Held for the page's
 * life, until the tab closes. */
const sections = new Map<string, TaskTabId>()

export const keepSection = (todoId: string, section: TaskTabId): void => { sections.set(todoId, section) }
export const keptSection = (todoId: string): TaskTabId | undefined => sections.get(todoId)
export const forgetSection = (todoId: string): void => { sections.delete(todoId) }
