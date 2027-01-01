/** The characters a Yjs transaction put in or took out, each with its id, in the order they stand in their text. */
import * as Y from 'yjs'

export interface Char {
  id: string
  ch: string
}

export interface Run {
  parent: Y.AbstractType<unknown>
  chars: Char[]
}

export const charId = (client: number, clock: number): string => `${client}:${clock}`

/** `pick` says which items belong to a run. One that does not, and still stands, ends it. */
export function runsOf(parent: Y.AbstractType<unknown>, pick: (item: Y.Item) => boolean): Run[] {
  const runs: Run[] = []
  let chars: Char[] = []
  const end = (): void => {
    if (chars.length) runs.push({ parent, chars })
    chars = []
  }
  for (let item = parent._start; item; item = item.right) {
    if (!(item.content instanceof Y.ContentString)) {
      if (!item.deleted && item.countable) end()
    } else if (pick(item)) {
      const { client, clock } = item.id
      const text = item.content.str
      for (let k = 0; k < text.length; k++) chars.push({ id: charId(client, clock + k), ch: text[k]! })
    } else if (!item.deleted) {
      end()
    }
  }
  end()
  return runs
}

/** Whether the text itself was made by this transaction. */
export const isMade = (tr: Y.Transaction, text: Y.AbstractType<unknown>): boolean => !!text._item && isNew(tr, text._item)

const isNew = (tr: Y.Transaction, item: Y.Item): boolean => item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0)

const parentOf = (struct: unknown): Y.AbstractType<unknown> | undefined =>
  struct instanceof Y.Item && struct.content instanceof Y.ContentString ? (struct.parent as Y.AbstractType<unknown>) : undefined

/** What is new and still stands. Read it in `afterTransaction`, before Yjs tidies up. */
export function insertedRuns(tr: Y.Transaction): Run[] {
  const parents = new Set<Y.AbstractType<unknown>>()
  for (const [client, after] of tr.afterState) {
    const before = tr.beforeState.get(client) ?? 0
    const structs = after > before ? tr.doc.store.clients.get(client)! : []
    for (let i = structs.length - 1; i >= 0 && structs[i]!.id.clock >= before; i--) {
      const parent = parentOf(structs[i])
      if (parent) parents.add(parent)
    }
  }
  return [...parents].flatMap((parent) => runsOf(parent, (item) => !item.deleted && isNew(tr, item)))
}

/** What stood before and was taken out. As above, read it in `afterTransaction`. */
export function deletedRuns(tr: Y.Transaction): Run[] {
  const parents = new Set<Y.AbstractType<unknown>>()
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    const parent = parentOf(struct)
    if (parent) parents.add(parent)
  })
  return [...parents].flatMap((parent) => runsOf(parent, (item) => Y.isDeleted(tr.deleteSet, item.id) && !isNew(tr, item)))
}

export const textOf = (chars: readonly Char[]): string => chars.map(({ ch }) => ch).join('')
