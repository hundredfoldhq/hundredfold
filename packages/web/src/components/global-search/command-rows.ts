import type { AvailableCommand } from "@/lib/commands"
import { fuzzyMatch } from "./fuzzy"
import { MRU_SHOWN } from "./command-history"

/* The command list, as rows. With nothing typed it is VS Code's: the commands
 * run last come first under "Recently used", then the rest in catalogue order.
 * With something typed it is one ranked list, best match first, and the run
 * order only breaks ties. A search over everything shows the closest few of them
 * above its results (`searchCommandRows`). */

export const RECENT_GROUP = "Recently used"
export const OTHER_GROUP = "Other commands"
export const MATCH_GROUP = "Commands"

/** How many commands a search over everything shows: enough to find one, few enough that the results stay in view. */
export const SEARCH_COMMANDS_SHOWN = 5

export interface CommandRow {
  id: string
  /** "Category: Title" — the one line the row reads, and what the highlight indexes. */
  label: string
  command: AvailableCommand
  group: string
  /** Indices into `label` to highlight. Empty when an alias, not the label, matched. */
  positions: number[]
}

export function commandLabel(command: AvailableCommand): string {
  const { category, title } = command.meta
  return category ? `${category}: ${title}` : title
}

function eligible(commands: readonly AvailableCommand[]): AvailableCommand[] {
  return commands.filter(command => command.meta.palette !== false)
}

export function commandRows(commands: readonly AvailableCommand[], filter: string, mru: readonly string[]): CommandRow[] {
  const shown = eligible(commands)
  const rank = (id: string) => {
    const at = mru.indexOf(id)
    return at === -1 ? Number.MAX_SAFE_INTEGER : at
  }
  const rowOf = (command: AvailableCommand, group: string, positions: number[]): CommandRow => ({
    id: command.meta.id, label: commandLabel(command), command, group, positions,
  })

  if (filter.trim() === "") {
    const byId = new Map(shown.map(command => [command.meta.id as string, command]))
    const recent: AvailableCommand[] = []
    for (const id of mru) {
      const command = byId.get(id)
      if (command && !recent.includes(command) && recent.length < MRU_SHOWN) recent.push(command)
    }
    const recentIds = new Set(recent.map(command => command.meta.id as string))
    return [
      ...recent.map(command => rowOf(command, RECENT_GROUP, [])),
      ...shown.filter(command => !recentIds.has(command.meta.id)).map(command => rowOf(command, OTHER_GROUP, [])),
    ]
  }

  const scored: { row: CommandRow; score: number; order: number }[] = []
  shown.forEach((command, order) => {
    const label = commandLabel(command)
    const onLabel = fuzzyMatch(filter, label)
    if (onLabel) {
      scored.push({ row: rowOf(command, MATCH_GROUP, onLabel.positions), score: onLabel.score, order })
      return
    }
    // An alias is a second name for the command: it finds it, ranked below a
    // hit on the label itself, and has nothing in the label to mark.
    let aliasScore: number | null = null
    for (const alias of command.meta.aliases ?? []) {
      const hit = fuzzyMatch(filter, alias)
      if (hit && (aliasScore === null || hit.score > aliasScore)) aliasScore = hit.score
    }
    if (aliasScore !== null) scored.push({ row: rowOf(command, MATCH_GROUP, []), score: aliasScore * 0.5, order })
  })
  scored.sort((a, b) => b.score - a.score || rank(a.row.id) - rank(b.row.id) || a.order - b.order)
  return scored.map(item => item.row)
}

/** Categories that only sort the command list. The others name what the command acts on ("Todo: Assign…"), so they are
 *  words to find it by; these would list every command under them for a search that happens to say "actions". */
const SORTING_CATEGORIES: ReadonlySet<string> = new Set(["Navigation", "Actions"])

/** Last of the matches, so that Enter on a looser word ("session") never starts with it. */
const DESTRUCTIVE: ReadonlySet<string> = new Set(["delete-session"])

/** What a search over everything can find a command by. */
function searchNames({ meta }: AvailableCommand, label: string): string[] {
  return [SORTING_CATEGORIES.has(meta.category) ? meta.title : label, ...(meta.aliases ?? [])]
}

/** Whether every word typed begins a word of `text`. */
function startsWords(words: readonly string[], text: string): boolean {
  const starts = text.toLowerCase().split(/\s+/)
  return words.every(word => starts.some(start => start.startsWith(word)))
}

/**
 * The commands a search over everything lists above its results. The match is stricter than the command list's
 * own: letters scattered through a name would put a command above the Todo or chat that was being looked for, so
 * each word typed has to begin a word of the command's name, or of one of its aliases.
 */
export function searchCommandRows(commands: readonly AvailableCommand[], query: string, mru: readonly string[]): CommandRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const found = commandRows(commands, query, mru)
    // Quick Open is the search already on screen.
    .filter(row => row.id !== "quick-open")
    .filter(row => searchNames(row.command, row.label).some(name => startsWords(words, name)))
  return [...found.filter(row => !DESTRUCTIVE.has(row.id)), ...found.filter(row => DESTRUCTIVE.has(row.id))]
    .slice(0, SEARCH_COMMANDS_SHOWN)
}
