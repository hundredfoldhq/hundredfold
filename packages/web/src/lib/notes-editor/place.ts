/**
 * Where typing goes. A screen asks for the caret before it takes an editor away, or notes where the words were
 * clicked while there was none, and has the next editor type there.
 */
import { TextSelection } from '@blocksuite/affine/std'
import type { BlockStdScope } from '@blocksuite/affine/std'

/** A block and how far into its text, a point on the screen, where the note's words begin, or a place in its title. */
export type NotePlace = { block: string; index: number } | { x: number; y: number } | { start: true } | { title: number }

interface InlineRoot extends HTMLElement {
  inlineEditor?: { toInlineRange(range: Range): { index: number } | null }
}

function caretPlace(std: BlockStdScope): NotePlace | undefined {
  const at = std.selection.find(TextSelection)
  return at ? { block: at.from.blockId, index: at.from.index + at.from.length } : undefined
}

const textOf = (std: BlockStdScope, block: string) => std.store.getBlock(block)?.model.text

/** The text nearest a point, for a click beside the words or between two lines. */
function nearest(host: HTMLElement, y: number): InlineRoot | undefined {
  const away = (element: Element) => {
    const { top, bottom } = element.getBoundingClientRect()
    return Math.max(top - y, y - bottom, 0)
  }
  return [...host.querySelectorAll<InlineRoot>('rich-text')].sort((a, b) => away(a) - away(b))[0]
}

function rangeAt(x: number, y: number): Range | null {
  const position = document.caretPositionFromPoint?.(x, y)
  if (!position) return document.caretRangeFromPoint?.(x, y) ?? null
  const range = document.createRange()
  range.setStart(position.offsetNode, position.offset)
  return range
}

/** The text a point is in, and how far into it. */
function clickedAt(host: HTMLElement, x: number, y: number): { text: InlineRoot; index: number } | undefined {
  const range = rangeAt(x, y)
  const element = range?.startContainer.parentElement
  const text = element && host.contains(element) ? element.closest<InlineRoot>('rich-text') : null
  const index = range && text?.inlineEditor?.toInlineRange(range)?.index
  return text && typeof index === 'number' ? { text, index } : undefined
}

function atPoint(std: BlockStdScope, host: HTMLElement, { x, y }: { x: number; y: number }) {
  const clicked = clickedAt(host, x, y)
  const text = clicked?.text ?? nearest(host, y)
  const block = text?.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
  return block ? { block, index: clicked?.index ?? textOf(std, block)?.length ?? 0 } : undefined
}

function atStart(host: HTMLElement) {
  const block = host.querySelector('rich-text')?.closest<HTMLElement>('[data-block-id]')?.dataset.blockId
  return block ? { block, index: 0 } : undefined
}

function resolve(std: BlockStdScope, host: HTMLElement, place: Exclude<NotePlace, { title: number }>) {
  if ('block' in place) return place
  return 'start' in place ? atStart(host) : atPoint(std, host, place)
}

/** The screen's field for the title, which it shows inside the editor. */
const titleField = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Title"]')

function typeInTitle(std: BlockStdScope, host: HTMLElement, at: number, words: string, focus: boolean): boolean {
  const title = (std.store.root as { props?: { title?: { yText: { length: number; insert(at: number, text: string): void } } } } | null)?.props?.title?.yText
  if (!title || std.store.readonly) return false
  const index = Math.min(at, title.length)
  if (words) std.store.transact(() => title.insert(index, words))
  const field = titleField(host)
  if (!focus || !field) return true
  field.focus({ preventScroll: true })
  // Once the field has been given the new title, which would put the caret at its end.
  requestAnimationFrame(() => field.setSelectionRange(index + words.length, index + words.length))
  return true
}

/** A title is one line: what was typed after Enter belongs in the words. */
function typeFromTitle(std: BlockStdScope, host: HTMLElement, at: number, words: string, focus: boolean): boolean {
  const [line = '', ...after] = words.split('\n')
  const taken = typeInTitle(std, host, at, line, focus && !after.length)
  return taken && after.length ? typeAt(std, host, { start: true }, after.join('\n'), focus) : taken
}

/** Where typing goes now: the title, or the caret in the words. */
export function placeNow(std: BlockStdScope, host: HTMLElement): NotePlace | undefined {
  const at = document.activeElement
  const field = titleField(host)
  if (field && at === field) return { title: field.selectionStart }
  return at?.closest('affine-page-root') && host.contains(at) ? caretPlace(std) : undefined
}

/**
 * Types `words` at a place, and with `focus` puts the caret after them. Without it the focus stays where the person has
 * put it: a caret set in the note would bring it back, and what is typed elsewhere would land here. False where the
 * place has no text to take the words.
 */
export function typeAt(std: BlockStdScope, host: HTMLElement, place: NotePlace, words: string, focus: boolean): boolean {
  if ('title' in place) return typeFromTitle(std, host, place.title, words, focus)
  const found = resolve(std, host, place)
  const text = found && textOf(std, found.block)
  if (!found || !text || std.store.readonly) return false
  const index = Math.min(found.index, text.length)
  if (words) std.store.transact(() => text.insert(words, index))
  if (!focus) return true
  // Now, so that no key pressed before the editor has drawn its caret is taken for one of the app's shortcuts.
  host.querySelector<HTMLElement>('affine-page-root')?.focus({ preventScroll: true })
  const at = { blockId: found.block, index: index + words.length, length: 0 }
  std.selection.setGroup('note', [std.selection.create(TextSelection, { from: at, to: null })])
  return true
}
