import type { BlockStdScope } from '@blocksuite/affine/std'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeysAtCaret } from './keys-at-caret'

type Caret = { index: number; length: number }

let host: HTMLElement
let words: HTMLElement
let line: HTMLElement
let editing = false
let mode = 'page'
let held: Caret | null = null
const set = vi.fn((caret: Caret) => { held = caret })
/** Told to read the browser's selection again. */
const read = vi.fn()
let selected: object | undefined
let watcher: KeysAtCaret

/** The browser's caret, so many letters into the line. */
const caretAt = (index: number) => {
  const range = document.createRange()
  range.setStart(line.firstChild!, index)
  range.collapse(true)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
}

const key = (name: string, on: Element = words, more: KeyboardEventInit = {}) => on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, ...more }))
const press = (on: Element = words) => on.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }))
const release = (on: Element = words) => on.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }))

beforeEach(() => {
  document.body.innerHTML = '<editor-host><div contenteditable="true"><div data-v-root="true">one two three</div><button contenteditable="false">fold</button></div></editor-host><input>'
  host = document.querySelector('editor-host')!
  words = host.querySelector('[contenteditable]')!
  line = host.querySelector('[data-v-root]')!
  held = { index: 0, length: 0 }
  selected = undefined
  editing = false
  mode = 'page'
  set.mockClear()
  Object.assign(line, { inlineEditor: { getInlineRange: () => held, setInlineRange: set, toInlineRange: (range: Range) => ({ index: range.startOffset, length: range.endOffset - range.startOffset }) } })
  read.mockClear()
  document.addEventListener('selectionchange', read)
  const std = {
    host,
    range: { rangeToTextSelection: () => null },
    get: () => ({ getEditorMode: () => mode, selection: { get editing() { return editing } } }),
    selection: { find: () => selected, slots: { changed: { subscribe: () => ({ unsubscribe: () => {} }) } } },
  } as unknown as BlockStdScope
  watcher = new KeysAtCaret(std)
  watcher.mounted()
})

afterEach(() => {
  watcher.unmounted()
  document.removeEventListener('selectionchange', read)
})

describe('a key acts where the caret is', () => {
  it('as soon as a press is let go', () => {
    caretAt(3)
    release()
    expect(held).toEqual({ index: 3, length: 0 })
  })

  it('at the next key, where a press that began in the words is let go outside them', () => {
    press()
    caretAt(8)
    release(document.body)
    expect(set).not.toHaveBeenCalled()
    key('Enter')
    expect(held).toEqual({ index: 8, length: 0 })

    // Not where the press began outside them.
    press(document.querySelector('input')!)
    caretAt(1)
    release(document.body)
    key('Enter')
    expect(held).toEqual({ index: 8, length: 0 })
  })

  it('also where the selection begins above the words', () => {
    selected = {}
    const range = document.createRange()
    range.setStart(words, 0)
    range.setEnd(line.firstChild!, 3)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    release()
    expect(read).toHaveBeenCalled()
  })

  it('leaves a selection made backwards for the editor to read, which keeps which way it runs', () => {
    document.getSelection()!.setBaseAndExtent(line.firstChild!, 7, line.firstChild!, 4)
    release()
    expect(read).toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
  })

  it('sets a backwards selection itself where a key is about to act on it', () => {
    caretAt(7)
    key('ArrowLeft')
    document.getSelection()!.setBaseAndExtent(line.firstChild!, 7, line.firstChild!, 4)
    key('b', words, { ctrlKey: true })
    expect(held).toEqual({ index: 4, length: 3 })
    expect(read).not.toHaveBeenCalled()
  })

  it('looks again at the next key after a press is let go', () => {
    caretAt(2)
    press()
    release()
    caretAt(9)
    key('Enter')
    expect(held).toEqual({ index: 9, length: 0 })
  })

  it('after a key that moved the caret, and after words composed', () => {
    caretAt(7)
    key('ArrowLeft')
    expect(set).not.toHaveBeenCalled()
    caretAt(6)
    key('Enter')
    expect(held).toEqual({ index: 6, length: 0 })

    caretAt(9)
    words.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true }))
    key('Tab')
    expect(held).toEqual({ index: 9, length: 0 })
  })

  it('sets nothing where the editor has the caret already, nor for a modifier or a key being composed', () => {
    held = { index: 2, length: 0 }
    caretAt(2)
    release()
    caretAt(5)
    key('ArrowRight')
    key('Shift')
    key('a', words, { isComposing: true })
    key('Enter', words, { keyCode: 229 })
    expect(set).not.toHaveBeenCalled()
  })

  it('but not for a field, a control among the words, or a canvas with no words being written', () => {
    caretAt(4)
    release(document.querySelector('input')!)
    release(host.querySelector('button')!)
    mode = 'edgeless'
    release()
    expect(set).not.toHaveBeenCalled()

    editing = true
    release()
    expect(held).toEqual({ index: 4, length: 0 })
  })
})
