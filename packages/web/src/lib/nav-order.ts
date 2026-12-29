/**
 * The operator's order for the navigation, `navigation:` in config.yaml: lists of item ids for the desktop rail, the
 * phone's bottom bar and the phone's More screen. A built-in item's id is its stable name (`chat`, `todos`, ...) and an
 * app's is `app:<id>`. A list may name what is not there (a feature switched off, an app not installed): it is skipped
 * where the list is read and kept where the list is rewritten.
 */
export interface NavigationOrder {
  sidebar?: string[]
  bottomBar?: string[]
  more?: string[]
}

export type NavigationList = keyof NavigationOrder

function idList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids = value.filter((entry): entry is string => typeof entry === "string")
  return ids.length > 0 ? ids : undefined
}

/** The lists as config holds them. config.yaml is edited by hand, so anything that is not a list of names is no list. */
export function navigationOrderOf(config: unknown): NavigationOrder {
  const lists = (config ?? {}) as Partial<Record<NavigationList, unknown>>
  return { sidebar: idList(lists.sidebar), bottomBar: idList(lists.bottomBar), more: idList(lists.more) }
}

/** The items a list names, in its order, each once. */
export function listedItems<T extends { id: string }>(items: readonly T[], list: readonly string[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  return [...new Set(list)].flatMap((id) => byId.get(id) ?? [])
}

/** Every item: the listed ones first in list order, then the rest in the order they came in. */
export function mergeOrder<T extends { id: string }>(items: readonly T[], list: readonly string[] = []): T[] {
  const listed = listedItems(items, list)
  return [...listed, ...items.filter((item) => !listed.includes(item))]
}

/**
 * The list to write once the items on screen are put in `shown` order. An id the screen does not show stays behind the
 * one it followed, so a reorder does not lose or move an app that is off for now.
 */
export function reorderedList(stored: readonly string[] = [], shown: readonly string[]): string[] {
  const visible = new Set(shown)
  const behind = new Map<string | null, string[]>()
  let anchor: string | null = null
  for (const id of new Set(stored)) {
    if (visible.has(id)) anchor = id
    else behind.set(anchor, [...(behind.get(anchor) ?? []), id])
  }
  return [...(behind.get(null) ?? []), ...shown.flatMap((id) => [id, ...(behind.get(id) ?? [])])]
}
