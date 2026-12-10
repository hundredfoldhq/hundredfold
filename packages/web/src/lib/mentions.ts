import type { Employee, MentionRoot } from "@/lib/api"

/* The @mention token rule. The gateway wakes an employee from a comment by this
 * same rule, so the picker and the chip renderer read it from here and the page
 * never highlights a name that will not wake anyone. */

/** A character that, directly before an `@`, makes it part of something else —
 *  an email address, a path, a handle, `@@`. */
const NOT_A_BOUNDARY = /[A-Za-z0-9_.@/-]/
const NAME_CHAR = /[A-Za-z0-9_-]/

/** A mention token found in text: `start` is the `@`, `end` is one past the name
 *  as the gateway reads it (trailing `-`/`_` left out), `name` is lowercased. */
export interface MentionToken {
  name: string
  start: number
  end: number
}

function atBoundary(text: string, at: number): boolean {
  return at === 0 || !NOT_A_BOUNDARY.test(text[at - 1])
}

/** Read the name that begins at `from`, or null when there is none. */
function readName(text: string, from: number): { name: string; end: number } | null {
  if (from >= text.length || !/[A-Za-z0-9]/.test(text[from])) return null
  let end = from + 1
  while (end < text.length && NAME_CHAR.test(text[end])) end++
  while (text[end - 1] === "-" || text[end - 1] === "_") end--
  return { name: text.slice(from, end).toLowerCase(), end }
}

/** Mention tokens in a run of prose. Code is the caller's business: the markdown
 *  renderer works on the parsed tree, so code never reaches this function. */
export function scanMentions(prose: string): MentionToken[] {
  const found: MentionToken[] = []
  for (let at = prose.indexOf("@"); at !== -1; at = prose.indexOf("@", at + 1)) {
    if (!atBoundary(prose, at)) continue
    const name = readName(prose, at + 1)
    if (name) found.push({ name: name.name, start: at, end: name.end })
  }
  return found
}

/** The tags that name a person rather than an employee: `@operator`, and a board
 *  member by their user id (`@usr_` and twelve hex digits; users have no handle).
 *  `name` is a lowercased token name from `scanMentions`. */
export type HumanTag = { kind: "operator" } | { kind: "member"; id: string }

const MEMBER_TAG = /^usr_[0-9a-f]{12}$/

export const OPERATOR_TAG = "operator"

export function humanTag(name: string): HumanTag | null {
  if (name === OPERATOR_TAG) return { kind: "operator" }
  return MEMBER_TAG.test(name) ? { kind: "member", id: name } : null
}

/** Plain text with its person tags read as the comment chips read them: `@operator` as `operatorLabel`, a member's
 *  `@usr_<id>` as their name. A member id `people` does not know stays as written, as the chip does. For one-line
 *  reason text shown outside the comment thread (Needs-you), where no markdown is rendered. */
export function withPersonNames(text: string, humans: { operatorLabel: string; people: Map<string, string> }): string {
  let out = ""
  let from = 0
  for (const token of scanMentions(text)) {
    const tag = humanTag(token.name)
    const label = tag?.kind === "operator" ? humans.operatorLabel : tag ? humans.people.get(tag.id) : undefined
    if (!label) continue
    out += `${text.slice(from, token.start)}@${label}`
    from = token.end
  }
  return out + text.slice(from)
}

/** The people a mention can name: the org's employees, system ones left out. */
export function mentionRoster(employees: Iterable<Employee>): Employee[] {
  return [...employees].filter((e) => !e.system)
}

/** The roster entry that stands for the portal when it is the org root: `name`
 *  is the mention that wakes it, `displayName` is the portal's own name. */
function mentionRootEntry(root: MentionRoot): Employee {
  return { name: root.mention, displayName: root.name, department: "", rank: "executive", engine: "", model: "", persona: "" }
}

/** `employees` and, when the portal is the org root, the portal too, as a
 *  roster entry named by its mention so the picker inserts it and the chip
 *  renderer shows its name. An employee who answers to the same mention keeps
 *  it — the gateway wakes the employee — so the root is left out then. */
export function withMentionRoot(employees: Employee[], root: MentionRoot | null | undefined): Employee[] {
  if (!root || employees.some((e) => e.name.toLowerCase() === root.mention)) return employees
  return [...employees, mentionRootEntry(root)]
}

/** `byName` and, when the portal is the org root, the portal too under its
 *  mention, so a comment body's `@` chips and the picker resolve it. For the
 *  surfaces that already hold a name map rather than a list. */
export function withMentionRootByName(
  byName: Map<string, Employee>,
  root: MentionRoot | null | undefined,
): Map<string, Employee> {
  if (!root || byName.has(root.mention)) return byName
  const entry = mentionRootEntry(root)
  return new Map([...byName, [entry.name, entry]])
}

/** The `@prefix` being typed at the caret, if any. `start` is the `@`. The
 *  prefix may be empty (a bare `@`). */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  let at = caret - 1
  while (at >= 0 && NAME_CHAR.test(text[at])) at--
  if (at < 0 || text[at] !== "@" || !atBoundary(text, at)) return null
  return { start: at, query: text.slice(at + 1, caret) }
}

export const MENTION_PICKER_LIMIT = 8

/** Roster members whose name or display name starts with `query`, case-insensitive. */
export function filterMentionCandidates(roster: Employee[], query: string): Employee[] {
  const q = query.toLowerCase()
  return roster
    .filter((e) => e.name.toLowerCase().startsWith(q) || e.displayName.toLowerCase().startsWith(q))
    .slice(0, MENTION_PICKER_LIMIT)
}

/** Replace the typed `@prefix` (from `start` to `caret`) with `@name ` and say
 *  where the caret belongs afterwards. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  name: string,
): { value: string; caret: number } {
  const inserted = `@${name} `
  return { value: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length }
}
