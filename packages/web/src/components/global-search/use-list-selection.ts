import { useState } from "react"

interface Picked {
  query: string
  key: string
  /** Which of the two lists it was picked in. */
  result: boolean
}

/**
 * The selected row of the palette's two lists, read as one: the commands first, then the results.
 *
 * A new query starts at the top. Within one query the selection is the row that was picked, not its position: the
 * results arrive after the commands are on screen, and replace the last query's. A picked result that has gone gives
 * way to the first of the new ones, never to a command, where Enter would run something. It is worked out as the
 * lists are rendered, so no render has the old position pointing into new lists (a command's form acts on the
 * result last selected).
 */
export function useListSelection(query: string, commandIds: readonly string[], resultKeys: readonly string[]) {
  const [picked, setPicked] = useState<Picked | null>(null)
  // Leaving a query drops its pick, so typing the same words again starts at the top too.
  if (picked && picked.query !== query) setPicked(null)
  const select = (index: number) => {
    const result = index >= commandIds.length
    const key = result ? resultKeys[index - commandIds.length] : commandIds[index]
    if (key !== undefined) setPicked({ query, key, result })
  }
  return [selectedIndex(picked, query, commandIds, resultKeys), select] as const
}

function selectedIndex(picked: Picked | null, query: string, commandIds: readonly string[], resultKeys: readonly string[]): number {
  if (!picked || picked.query !== query) return 0
  if (!picked.result) return Math.max(0, commandIds.indexOf(picked.key))
  if (resultKeys.length === 0) return 0
  return commandIds.length + Math.max(0, resultKeys.indexOf(picked.key))
}
