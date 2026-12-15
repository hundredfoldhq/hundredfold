import type { CommandId } from "@/lib/commands"

/* The overlay's verbs. Each is a command in the registry that, once picked,
 * opens a form in the palette rather than doing its work outright. Typing never
 * commits one: a leading ">" only switches the list to commands, and ">new chat"
 * is a search over command names that happens to start with a verb's word. The
 * form opens when the command is picked, and at no other time. */

export type VerbName = "assign" | "move" | "run" | "new"

export interface Verb {
  name: VerbName
  /** The registry command that enters this verb's form. */
  commandId: CommandId
  /** What the pill in the field reads while the form is open. */
  label: string
  /** The kind of row the verb acts on. Absent where the verb needs no object. */
  object?: "todo" | "cron"
  /** The line the form's placeholder gives the field. Absent where the field is unused. */
  argumentHint?: string
  /** The verb starts real work, so its form confirms: ⏎ hands the confirm the
   *  focus and pressing it is a second, deliberate keystroke. */
  confirms?: boolean
}

export const VERBS: readonly Verb[] = [
  { name: "assign", commandId: "todo-assign", label: "Todo: Assign", object: "todo" },
  { name: "move", commandId: "todo-move", label: "Todo: Move", object: "todo" },
  { name: "run", commandId: "cron-run", label: "Cron: Run Now", object: "cron", confirms: true },
  { name: "new", commandId: "todo-new", label: "Todo: New", argumentHint: "Title for the new Todo" },
]

export const COMMAND_PREFIX = ">"

/** Whether the field is in command mode: it opens with ">", and nothing else
 *  puts it there. */
export function isCommandQuery(query: string): boolean {
  return query.startsWith(COMMAND_PREFIX)
}

/** What follows the ">": the text the command list is filtered by. */
export function commandFilter(query: string): string {
  return isCommandQuery(query) ? query.slice(COMMAND_PREFIX.length) : query
}

export function verbForCommand(id: string): Verb | undefined {
  return VERBS.find(verb => verb.commandId === id)
}

/** ⏎ hands the field over to the form. The confirming verb only takes the
 *  focus; the rest open their control outright. */
export function activatePrimary(verb: Verb): void {
  const control = document.querySelector<HTMLElement>("[data-command-primary]")
  if (!control) return
  control.focus()
  if (!verb.confirms) control.click()
}
