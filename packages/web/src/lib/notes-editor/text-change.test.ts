import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { textChange } from './text-change'

/** As the editor writes it, into a text that somebody else reads. */
function written(now: string, next: string): string {
  const doc = new Y.Doc()
  const text = doc.getText('title')
  text.insert(0, now)
  const { at, remove, insert } = textChange(now, next)
  if (remove) text.delete(at, remove)
  if (insert) text.insert(at, insert)
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  return other.getText('title').toString()
}

describe('a change of title', () => {
  it.each([
    ['🎉🎈', '🎈'], ['🎉🎈', '🎉'], ['🎈', '🎉🎈'], ['🎉', '🎈'], ['a🎉b', 'a🎊b'], ['x𝒜', 'x𝒜𝒜'], ['\u{1F600}', '\u{1F200}'],
    ['Plan', 'Garden plan'], ['Garden plan', ''], ['', '🎉'],
  ])('%s becomes %s', (now, next) => {
    expect(written(now, next)).toBe(next)
  })

  it('touches only what differs', () => {
    expect(textChange('Garden plan', 'Garden plans')).toEqual({ at: 11, remove: 0, insert: 's' })
  })
})
