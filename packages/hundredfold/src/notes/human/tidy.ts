/**
 * Formatting that marks nothing: a mark set and set again, or ended, with no character in between, or with none after it
 * at all. It does not show and Yjs keeps it, with its value. Taking it out changes no character's formatting.
 */
import * as Y from "yjs"

/** Takes such marks out of one text. */
function tidyText(text: Y.Text, tr: Y.Transaction): void {
  // By key, the mark that has reached no character yet. One that ends a mark, with null, is never taken: what it ends
  // would run on.
  const open = new Map<string, Y.Item>()
  const empty: Y.Item[] = []
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue
    if (item.countable) open.clear()
    if (!(item.content instanceof Y.ContentFormat)) continue
    const { key, value } = item.content
    const before = open.get(key)
    if (before) empty.push(before)
    if (value === null) open.delete(key)
    else open.set(key, item)
  }
  for (const item of [...empty, ...open.values()]) item.delete(tr)
}

function tidy(value: unknown, tr: Y.Transaction): void {
  if (value instanceof Y.Text) tidyText(value, tr)
  else if (value instanceof Y.Map) for (const inner of value.values()) tidy(inner, tr)
  else if (value instanceof Y.Array) for (const inner of value) tidy(inner, tr)
}

/** Takes out, in one transaction, every mark in the note that marks nothing. */
export function dropEmptyMarks(doc: Y.Doc): void {
  doc.transact((tr) => tidy(doc.getMap("blocks"), tr))
}
