import type { AvailableCommand } from "@/lib/commands"
import { fuzzyMatch } from "./fuzzy"
import { MRU_SHOWN } from "./command-history"

/* The command list, as rows. With nothing typed it is VS Code's: the commands
 * run last come first under "recently used", then the rest in catalogue order.
 * With something typed it is one ranked list, best match first, and the run
 * order only breaks ties. */

export const RECENT_GROUP = "recently used"
export const OTHER_GROUP = "other commands"
export const MATCH_GROUP = "commands"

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
